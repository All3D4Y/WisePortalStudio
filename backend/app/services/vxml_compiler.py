"""Deotis WISEPORTAL `.xml` -> `.vxml` VXML 2.0 compiler & Golden Test comparator.

Faithfully implements Deotis WISEPORTAL compilation rules verified against live
production `.xml`/`.vxml` pairs:
1. EUC-KR encoding declaration (`<?xml version="1.0" encoding="euc-kr"?>`)
2. Comparison operator replacement in `cond`: `>` -> `)`, `<` -> `(`
3. `<CALLTRANS4>/<CALLTANS>` UUI & transfer generation (`PopData` -> MASTER_UUI/FIELD)
4. `FLOWDAY4` (8) & `FLOWTIME4` (9) branch compilation from `<Link Tag="...">`
5. `FLOWDTMF4` (2) error-prompt inheritance from `START4/ERR`
6. Automatic exclusion of orphan (unreachable) nodes & memo nodes (`tablekind=40`)
"""
from __future__ import annotations

import difflib
import re
import xml.etree.ElementTree as ET
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Set, Tuple
from xml.sax.saxutils import escape

from app.services.xml_parser import (
    ParsedScenario,
    ScenarioEdge,
    ScenarioNode,
    VoiceRef,
    decode_wise_xml,
    parse_select_voice,
)


def deotis_cond_escape(expr: str) -> str:
    """Deotis VXML 2.0 replaces `>` with `)` and `<` with `(` inside `cond` attributes."""
    # Replace only comparison operators, preserving already-converted forms
    out = expr.replace(">=", ")=").replace("<=", "(=")
    out = out.replace(">", ")").replace("<", "(")
    return out


def _xml_attr(val: str) -> str:
    return escape(val, {'"': "&quot;"})


def _bargein_bool(val: str, default: str = "false") -> str:
    if val == "1" or val.lower() == "true":
        return "true"
    if val == "0" or val.lower() == "false":
        return "false"
    return default


def _format_time_cond(tag_value: str) -> str:
    digits = tag_value.strip()
    if len(digits) == 8 and digits.isdigit():
        return f"{digits[:4]}-{digits[4:]}"
    return digits


def _render_voice_items(
    voices: List[VoiceRef],
    indent: str,
    bargein_switch: Optional[str] = None,
    bargein_dtmf: Optional[str] = None,
) -> Tuple[List[str], List[str]]:
    """Render <audio> or <sayas><value/></sayas> tags and collect referenced TTS variables."""
    lines: List[str] = []
    sayas_vars: List[str] = []
    for v in voices:
        sub_up = v.subkind.upper()
        if sub_up == "TTS":
            # Literal TTS text (not a variable — do NOT emit <value name="..."/>)
            if v.file_path:
                sclass = v.kind.lower() or "text"
                lines.append(f'{indent}<sayas class="{_xml_attr(sclass)}">')
                lines.append(f'{indent}  <value expr="{_xml_attr(v.file_path)}" />')
                lines.append(f"{indent}</sayas>")
            continue
        if sub_up == "VARIABLE" or (v.kind.lower() != "file" and v.var_name):
            vname = v.var_name or v.file_path.split("--")[0]
            if vname:
                if vname not in sayas_vars:
                    sayas_vars.append(vname)
                sclass = v.kind.lower() or "text"
                lines.append(f'{indent}<sayas class="{_xml_attr(sclass)}">')
                lines.append(f'{indent}  <value expr="{_xml_attr(vname)}" />')
                lines.append(f"{indent}</sayas>")
            continue
        if not v.file_path:
            continue
        attrs = [f'src="{_xml_attr(v.file_path)}"']
        if bargein_switch is not None:
            attrs.append(f'bargeinswitch="{bargein_switch}"')
        if bargein_dtmf is not None:
            attrs.append(f'bargeindtmf="{bargein_dtmf}"')
        lines.append(f"{indent}<audio {' '.join(attrs)} />")
    return lines, sayas_vars


def _render_audio_tags(
    voices: List[VoiceRef],
    indent: str,
    bargein_switch: Optional[str] = None,
    bargein_dtmf: Optional[str] = None,
) -> List[str]:
    lines, _ = _render_voice_items(voices, indent, bargein_switch=bargein_switch, bargein_dtmf=bargein_dtmf)
    return lines


def _collect_vars_from_expr(expr: str) -> List[str]:
    """Extract candidate variable identifiers from condition expressions."""
    # Strip string literals first
    stripped = re.sub(r"'[^']*'", " ", expr)
    tokens = re.findall(r"\b[a-zA-Z_][a-zA-Z0-9_]*\b", stripped)
    keywords = {
        "and", "or", "not", "true", "false", "null", "day", "time", "dnis",
        "ANI", "DNIS", "DATE", "TIME", "CALLDATA", "DIGIT_STOPREASON", "WAIT",
        "RECV", "STR", "SOUND", "TIMEOUT",
    }
    seen: List[str] = []
    for t in tokens:
        if t not in keywords and t not in seen:
            seen.append(t)
    return seen


def _transfer_mode_str(code: str) -> str:
    mapping = {"0": "bridge", "1": "blind", "2": "consultation"}
    return mapping.get(code, "blind")


def _extract_outgoing(parsed: ParsedScenario) -> Dict[str, List[ScenarioEdge]]:
    out: Dict[str, List[ScenarioEdge]] = {}
    for e in parsed.edges:
        if e.enabled:
            out.setdefault(e.source, []).append(e)
    return out


def _reachable_order(parsed: ParsedScenario, outgoing: Dict[str, List[ScenarioEdge]]) -> List[ScenarioNode]:
    """Return executable nodes reachable from START4 in BFS traversal order."""
    nmap = parsed.node_map
    if not parsed.start_key or parsed.start_key not in nmap:
        return [n for n in parsed.nodes if not n.is_memo and n.tablekind != 0]

    visited: Set[str] = {parsed.start_key}
    order: List[ScenarioNode] = []
    q: deque[str] = deque([parsed.start_key])
    while q:
        curr = q.popleft()
        for e in outgoing.get(curr, []):
            nxt = e.target
            if nxt in nmap and nxt not in visited:
                visited.add(nxt)
                node = nmap[nxt]
                if not node.is_memo and node.tablekind != 0:
                    order.append(node)
                q.append(nxt)
    return order


def compile_node_form(
    node: ScenarioNode,
    out_edges: List[ScenarioEdge],
    start_err_defaults: Dict[str, str],
    uui_resolver: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
    packet_resolver: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
    known_vars: Optional[Set[str]] = None,
) -> str:
    """Compile a single Deotis node into its VXML 2.0 `<form id="...">` XML block."""
    memory = "true" if node.common.get("itemLocationMemory") == "1" else "false"
    lines: List[str] = [f'  <form id="{_xml_attr(node.key)}" memory="{memory}">']

    # Optional XML comment from memo
    if node.memo:
        safe_memo = node.memo.replace("--", "- -")
        lines.append(f"    <!--{safe_memo}-->")

    # Universal Deotis <servicecode ... /> tag whenever COMMON/itemservicecode is set
    svc_code = (node.common.get("itemservicecode") or "").strip()
    if svc_code:
        svc_name = node.common.get("itemservicename", "")
        trace = (node.common.get("itemCTILink", "false") or "false").lower()
        svc_dn = node.common.get("itemDN", "")
        svc_ani = node.common.get("itemANI", "")
        svc_dig = node.common.get("itemDigitAtService", "")
        svc_rsn = node.common.get("itemReasonAtService", "0")
        svc_dst = node.common.get("itemQueueNumToAgent", "0")
        svc_uui = node.common.get("itemPopupInfoToAgent", "")
        lines.append(
            f'    <servicecode name="{_xml_attr(svc_code)}" desc="{_xml_attr(svc_name)}" '
            f'traceinfo="{_xml_attr(trace)}" dn="{_xml_attr(svc_dn)}" ani="{_xml_attr(svc_ani)}" '
            f'digits="{_xml_attr(svc_dig)}" reason="{_xml_attr(svc_rsn)}" '
            f'dest="{_xml_attr(svc_dst)}" uui="{_xml_attr(svc_uui)}" />'
        )

    tk = node.tablekind
    next_edge = next((e for e in out_edges if e.tag_type == "N"), out_edges[0] if out_edges else None)

    if tk == 1:  # PLAYVOICE4
        pv = node.properties.get("PLAYVOICE", {})
        clear = _bargein_bool(pv.get("ClearDTMF", "0"), "false")
        bs = _bargein_bool(pv.get("BargeinSwitch", "0"), "false")
        bd = _bargein_bool(pv.get("BargeinDTMF", "1"), "true")
        pv_voices = [v for v in node.voices if v.source_field == "SelectVoice"]
        audio_lines, sayas_vars = _render_voice_items(pv_voices, "      ", bargein_switch=bs, bargein_dtmf=bd)
        for sv in sayas_vars:
            lines.append(f'    <value name="{_xml_attr(sv)}" />')
        if audio_lines:
            lines.append(f'    <block clear="{clear}">')
            lines.extend(audio_lines)
            lines.append("    </block>")
        else:
            lines.append(f'    <block clear="{clear}" />')
        if next_edge:
            lines.append(f'    <goto next="#{_xml_attr(next_edge.target)}" />')

    elif tk == 2:  # FLOWDTMF4
        pv = node.properties.get("PLAYVOICE", {})
        err = node.properties.get("ERR", {})
        fd = node.properties.get("FLOWDTMF", {})

        max_time = err.get("ErrMaxTime") or start_err_defaults.get("ErrMaxTime") or "5"
        max_count = err.get("ErrMaxCount") or start_err_defaults.get("ErrMaxCount") or "3"
        bargein = _bargein_bool(fd.get("BargeinDTMF", pv.get("BargeinDTMF", "1")), "true")
        clear = _bargein_bool(pv.get("ClearDTMF", "0"), "false")
        bs = _bargein_bool(pv.get("BargeinSwitch", "0"), "false")
        bd = _bargein_bool(pv.get("BargeinDTMF", "1"), "true")

        pv_voices = [v for v in node.voices if v.source_field == "SelectVoice"]
        audio_lines, sayas_vars = _render_voice_items(pv_voices, "        ", bargein_switch=bs, bargein_dtmf=bd)
        for sv in sayas_vars:
            lines.append(f'    <value name="{_xml_attr(sv)}" />')

        lines.append('    <property name="maxdigits" value="1" />')
        lines.append(f'    <property name="timeout" value="{_xml_attr(max_time)}s" />')
        lines.append(f'    <property name="count" value="{_xml_attr(max_count)}" />')
        lines.append(f'    <prompt bargein="{bargein}">')
        if audio_lines:
            lines.append(f'      <block clear="{clear}">')
            lines.extend(audio_lines)
            lines.append("      </block>")
        else:
            lines.append(f'      <block clear="{clear}" />')
        lines.append("    </prompt>")

        var_name = fd.get("VarName", "")
        lines.append(f'    <assign name="{_xml_attr(var_name)}" expr="inputdigit" />')

        over_edge = None
        for e in out_edges:
            if e.tag_type == "D" and e.tag_value:
                if e.tag_value.upper() == "OVER":
                    over_edge = e
                else:
                    lines.append(f'    <choice dtmf="{_xml_attr(e.tag_value)}" next="#{_xml_attr(e.target)}" />')

        # Inherit ERR prompts from START4/ERR when node's own ERR field is empty
        has_custom_time_err = bool(err.get("ErrTimeOver"))
        err_input_raw = err.get("ErrInput") or start_err_defaults.get("ErrInput") or ""
        err_time_default_raw = start_err_defaults.get("ErrTimeOver") or err.get("ErrTimeOver") or ""
        err_time_node_raw = err.get("ErrTimeOver") or start_err_defaults.get("ErrTimeOver") or ""
        err_count_raw = err.get("ErrCountOver") or start_err_defaults.get("ErrCountOver") or ""

        err_input_v = parse_select_voice(err_input_raw, "ErrInput")
        err_time_default_v = parse_select_voice(err_time_default_raw, "ErrTimeOver")
        err_time_node_v = parse_select_voice(err_time_node_raw, "ErrTimeOver")
        err_count_v = parse_select_voice(err_count_raw, "ErrCountOver")
        last_bargein = _bargein_bool(err.get("ErrLastBargein", start_err_defaults.get("ErrLastBargein", "0")), "false")
        end_action = f'        <goto next="#{_xml_attr(over_edge.target)}" />' if over_edge else "        <disconnect />"

        # <nomatch>
        if err_input_v or err_time_default_v or err_count_v:
            lines.append("    <nomatch>")
            lines.append("      <repromptend>")
            lines.extend(_render_audio_tags(err_count_v, "        ", bargein_dtmf=last_bargein))
            lines.append(end_action)
            lines.append("      </repromptend>")
            if err_time_default_v or err_input_v:
                lines.append("      <if cond=\"DIGIT_STOPREASON == 'TIMEOUT'\">")
                lines.extend(_render_audio_tags(err_time_default_v or err_input_v, "        "))
                lines.append("        <else />")
                lines.extend(_render_audio_tags(err_input_v, "        "))
                lines.append("      </if>")
            lines.append("      <reprompt />")
            lines.append("    </nomatch>")

        # <noinput>
        lines.append("    <noinput>")
        lines.append("      <repromptend>")
        if (not has_custom_time_err or bool(err.get("ErrCountOver"))) and err_count_v:
            lines.extend(_render_audio_tags(err_count_v, "        ", bargein_dtmf=last_bargein))
        lines.append(end_action)
        lines.append("      </repromptend>")
        lines.extend(_render_audio_tags(err_time_node_v, "      "))
        lines.append("      <reprompt />")
        lines.append("    </noinput>")

    elif tk == 3:  # INPUTDTMF4
        pv = node.properties.get("PLAYVOICE", {})
        inp = node.properties.get("INPUTDTMF", {})
        err = node.properties.get("ERR", {})
        max_len = (inp.get("VarLength") or inp.get("MaxDigit") or inp.get("DigitLength") or "").strip()
        end_digits = inp.get("EndDigits", "")
        end_check = _bargein_bool(inp.get("EndCheck", "0"), "false")
        max_time = err.get("ErrMaxTime") or start_err_defaults.get("ErrMaxTime") or "5"
        max_count = err.get("ErrMaxCount") or start_err_defaults.get("ErrMaxCount") or "3"
        bargein = _bargein_bool(inp.get("BargeinDTMF", pv.get("BargeinDTMF", "1")), "true")
        clear = _bargein_bool(pv.get("ClearDTMF", "0"), "false")
        bs = _bargein_bool(pv.get("BargeinSwitch", "0"), "false")
        bd = _bargein_bool(pv.get("BargeinDTMF", "1"), "true")
        var_name = inp.get("VarName", "")

        pv_voices = [v for v in node.voices if v.source_field == "SelectVoice"]
        audio_lines, sayas_vars = _render_voice_items(pv_voices, "          ", bargein_switch=bs, bargein_dtmf=bd)
        for sv in sayas_vars:
            lines.append(f'    <value name="{_xml_attr(sv)}" />')

        lines.append(f'    <property name="timeout" value="{_xml_attr(max_time)}s" />')
        lines.append(f'    <property name="count" value="{_xml_attr(max_count)}" />')
        if max_len:
            lines.append(f'    <property name="maxdigits" value="{_xml_attr(max_len)}" />')
        if end_digits:
            lines.append(f'    <property name="enddigit" value="{_xml_attr(end_digits)}" last="{end_check}" />')

        lines.append(f'    <field name="{_xml_attr(var_name)}">')
        lines.append(f'      <prompt bargein="{bargein}">')
        if audio_lines:
            lines.append(f'        <block clear="{clear}">')
            lines.extend(audio_lines)
            lines.append("        </block>")
        else:
            lines.append(f'        <block clear="{clear}" />')
        lines.append("      </prompt>")
        lines.append("    </field>")

        has_custom_time_err = bool(err.get("ErrTimeOver"))
        err_input_raw = err.get("ErrInput") or start_err_defaults.get("ErrInput") or ""
        err_time_default_raw = start_err_defaults.get("ErrTimeOver") or err.get("ErrTimeOver") or ""
        err_time_node_raw = err.get("ErrTimeOver") or start_err_defaults.get("ErrTimeOver") or ""
        err_count_raw = err.get("ErrCountOver") or start_err_defaults.get("ErrCountOver") or ""
        err_input_v = parse_select_voice(err_input_raw, "ErrInput")
        err_time_default_v = parse_select_voice(err_time_default_raw, "ErrTimeOver")
        err_time_node_v = parse_select_voice(err_time_node_raw, "ErrTimeOver")
        err_count_v = parse_select_voice(err_count_raw, "ErrCountOver")
        last_bargein = _bargein_bool(err.get("ErrLastBargein", start_err_defaults.get("ErrLastBargein", "0")), "false")
        over_edge = next((e for e in out_edges if e.tag_type == "D" and e.tag_value.upper() == "OVER"), None)
        end_action = f'        <goto next="#{_xml_attr(over_edge.target)}" />' if over_edge else "        <disconnect />"

        lines.append("    <noinput>")
        lines.append("      <repromptend>")
        if (not has_custom_time_err or bool(err.get("ErrCountOver"))) and err_count_v:
            lines.extend(_render_audio_tags(err_count_v, "        ", bargein_dtmf=last_bargein))
        lines.append(end_action)
        lines.append("      </repromptend>")
        lines.extend(_render_audio_tags(err_time_node_v, "      "))
        lines.append("      <reprompt />")
        lines.append("    </noinput>")

        if err_input_v or err_time_default_v or err_count_v:
            lines.append("    <nomatch>")
            lines.append("      <repromptend>")
            lines.extend(_render_audio_tags(err_count_v, "        ", bargein_dtmf=last_bargein))
            lines.append(end_action)
            lines.append("      </repromptend>")
            if err_time_default_v or err_input_v:
                lines.append("      <if cond=\"DIGIT_STOPREASON == 'TIMEOUT'\">")
                lines.extend(_render_audio_tags(err_time_default_v or err_input_v, "        "))
                lines.append("        <else />")
                lines.extend(_render_audio_tags(err_input_v, "        "))
                lines.append("      </if>")
            lines.append("      <reprompt />")
            lines.append("    </nomatch>")

        lines.append("    <filled>")
        lines.append(f'      <assign name="{_xml_attr(var_name)}" expr="inputdigit" />')
        if next_edge:
            lines.append(f'      <goto next="#{_xml_attr(next_edge.target)}" />')
        lines.append("    </filled>")

    elif tk == 4:  # FLOWDNIS4
        lines.append('    <var name="dnis" />')
        lines.append('    <assign name="ctievent" expr="dnis" />')
        lines.append("    <block>")
        val_edges = [e for e in out_edges if e.tag_type == "S" and e.tag_value]
        else_edge = next((e for e in out_edges if e.tag_type == "S" and not e.tag_value), None)
        if val_edges:
            for idx, e in enumerate(val_edges):
                tag_kw = "if" if idx == 0 else "elseif"
                if idx == 0:
                    lines.append(f'      <if cond="dnis == \'{_xml_attr(e.tag_value)}\'">')
                else:
                    lines.append(f'        <elseif cond="dnis == \'{_xml_attr(e.tag_value)}\'" />')
                lines.append(f'        <goto next="#{_xml_attr(e.target)}" />')
            if else_edge:
                lines.append("        <else />")
                lines.append(f'        <goto next="#{_xml_attr(else_edge.target)}" />')
            lines.append("      </if>")
        elif else_edge:
            lines.append(f'      <goto next="#{_xml_attr(else_edge.target)}" />')
        lines.append("    </block>")

    elif tk == 5:  # CALLEND4
        pv = node.properties.get("PLAYVOICE", {})
        clear = _bargein_bool(pv.get("ClearDTMF", "0"), "false")
        pv_voices = [v for v in node.voices if v.source_field == "SelectVoice"]
        lines.append("    <block>")
        if pv_voices:
            lines.append(f'      <block clear="{clear}">')
            lines.extend(_render_audio_tags(pv_voices, "        ", bargein_switch="false", bargein_dtmf="true"))
            lines.append("      </block>")
        else:
            lines.append(f'      <block clear="{clear}" />')
        lines.append("      <disconnect />")
        lines.append("    </block>")

    elif tk == 6:  # CALLTRANS4 (<CALLTANS> vendor typo!)
        ct = node.transfer_info or {}
        dn = ct.get("dn", "")
        acd = ct.get("acd", "")
        pop_data = ct.get("pop_data", "")
        uui_token = ct.get("uui_token", "|") or "|"
        mode = _transfer_mode_str(ct.get("transfer_mode", "1"))
        reason = ct.get("transfer_reason", "")
        result = ct.get("transfer_result", "")

        uui_expr = ""
        uui_vars: List[str] = []
        if pop_data and uui_resolver:
            resolved = uui_resolver(pop_data)
            if resolved:
                uui_expr = resolved.get("expr", "")
                uui_vars = resolved.get("vars", [])
        elif pop_data:
            uui_expr = f"__UUI_CODE_{pop_data}__"

        if pop_data:
            lines.append('    <value name="uui" />')
        if dn and not dn.isdigit():
            lines.append(f'    <value name="{_xml_attr(dn)}" />')
        if acd and not acd.isdigit():
            lines.append(f'    <value name="{_xml_attr(acd)}" />')
        for vname in uui_vars:
            lines.append(f'    <value name="{_xml_attr(vname)}" />')

        lines.append("    <block>")
        pv = node.properties.get("PLAYVOICE", {})
        clear = _bargein_bool(pv.get("ClearDTMF", "0"), "false")
        pv_voices = [v for v in node.voices if v.source_field == "SelectVoice"]
        if pv_voices:
            lines.append(f'      <block clear="{clear}">')
            lines.extend(_render_audio_tags(pv_voices, "        ", bargein_switch="false", bargein_dtmf="true"))
            lines.append("      </block>")
        else:
            lines.append(f'      <block clear="{clear}" />')
        if pop_data and uui_expr:
            lines.append(
                f'      <attach name="uui" type="value" token="{_xml_attr(uui_token)}" expr="{_xml_attr(uui_expr)}" />'
            )
        t_attrs = ['name="calling"']
        if dn:
            t_attrs.append(f'dest="{_xml_attr(dn)}"')
        t_attrs.append(f'attach="{"uui" if (pop_data or not dn) else ""}"')
        t_attrs.append(f'mode="{mode}"')
        t_attrs.append(f'reason="{_xml_attr(reason)}"')
        t_attrs.append(f'result="{_xml_attr(result)}"')
        if acd:
            t_attrs.append(f'errdest="{_xml_attr(acd)}"')
        lines.append(f"      <transfer {' '.join(t_attrs)} />")
        lines.append("      <disconnect />")
        lines.append("    </block>")

    elif tk == 8:  # FLOWDAY4 (branch conditions in <Link Tag="A|idx|day">)
        val_edges = [e for e in out_edges if e.tag_type == "A" and e.tag_value]
        else_edge = next((e for e in out_edges if e.tag_type == "A" and not e.tag_value), None)
        if val_edges:
            for idx, e in enumerate(val_edges):
                if idx == 0:
                    lines.append(f'    <if cond="day == \'{_xml_attr(e.tag_value)}\'">')
                else:
                    lines.append(f'      <elseif cond="day == \'{_xml_attr(e.tag_value)}\'" />')
                lines.append(f'      <goto next="#{_xml_attr(e.target)}" />')
            if else_edge:
                lines.append("      <else />")
                lines.append(f'      <goto next="#{_xml_attr(else_edge.target)}" />')
            lines.append("    </if>")
        elif else_edge:
            lines.append(f'    <goto next="#{_xml_attr(else_edge.target)}" />')

    elif tk == 9:  # FLOWTIME4 (branch conditions in <Link Tag="T|idx|HHMMHHMM">)
        val_edges = [e for e in out_edges if e.tag_type == "T" and e.tag_value]
        else_edge = next((e for e in out_edges if e.tag_type == "T" and not e.tag_value), None)
        lines.append("    <block>")
        if val_edges:
            for idx, e in enumerate(val_edges):
                trange = _format_time_cond(e.tag_value)
                if idx == 0:
                    lines.append(f'      <if cond="time == \'{_xml_attr(trange)}\'">')
                else:
                    lines.append(f'        <elseif cond="time == \'{_xml_attr(trange)}\'" />')
                lines.append(f'        <goto next="#{_xml_attr(e.target)}" />')
            if else_edge:
                lines.append("        <else />")
                lines.append(f'        <goto next="#{_xml_attr(else_edge.target)}" />')
            lines.append("      </if>")
        elif else_edge:
            lines.append(f'      <goto next="#{_xml_attr(else_edge.target)}" />')
        lines.append("    </block>")

    elif tk == 10:  # LINKSCENARIO4
        target_vxml = node.link_scenario or ""
        lines.append(f'    <link next="{_xml_attr(target_vxml)}" />')

    elif tk == 11:  # FLOWCONDITION4
        cond_edges = [e for e in out_edges if e.tag_type == "C" and e.condition_expr]
        else_edge = next((e for e in out_edges if e.tag_type == "C" and not e.condition_expr), None)
        declared: List[str] = []
        for e in cond_edges:
            for v in _collect_vars_from_expr(e.condition_expr):
                if v not in declared:
                    declared.append(v)
                    lines.append(f'    <value name="{_xml_attr(v)}" />')
        if cond_edges:
            for idx, e in enumerate(cond_edges):
                cond_vxml = deotis_cond_escape(e.condition_expr)
                if idx == 0:
                    lines.append(f'    <if cond="{_xml_attr(cond_vxml)}">')
                else:
                    lines.append(f'      <elseif cond="{_xml_attr(cond_vxml)}" />')
                lines.append(f'      <goto next="#{_xml_attr(e.target)}" />')
            if else_edge:
                lines.append("      <else />")
                lines.append(f'      <goto next="#{_xml_attr(else_edge.target)}" />')
            lines.append("    </if>")
        elif else_edge:
            lines.append(f'    <goto next="#{_xml_attr(else_edge.target)}" />')

    elif tk == 13:  # SERVERTCPIP4
        sc = node.server_comm or {}
        send_pkt = sc.get("send_packet") or {}
        recv_pkt = sc.get("recv_packet") or {}
        timeout = sc.get("timeout", "15") or "15"
        send_token = sc.get("send_token", "|") or "|"
        recv_token = sc.get("recv_token", "|") or "|"
        recv_len = sc.get("recv_length", "4") or "4"
        async_timeout = sc.get("async_timeout", "15") or "15"

        send_expr = f"__PACKET_{send_pkt.get('packet_code', '')}__"
        recv_expr = f"__PACKET_{recv_pkt.get('packet_code', '')}__"
        comm_ip = "127.0.0.1"
        comm_port = "8090"
        pkt_vars: List[str] = []
        if packet_resolver:
            if send_pkt.get("packet_code"):
                rs = packet_resolver(send_pkt["packet_code"])
                if rs:
                    send_expr = rs.get("expr", send_expr)
                    comm_ip = rs.get("ip", comm_ip) or comm_ip
                    comm_port = rs.get("port", comm_port) or comm_port
                    pkt_vars.extend(rs.get("vars", []))
            if recv_pkt.get("packet_code"):
                rr = packet_resolver(recv_pkt["packet_code"])
                if rr:
                    recv_expr = rr.get("expr", recv_expr)
                    pkt_vars.extend(rr.get("vars", []))

        seen_v: Set[str] = set()
        for vn in pkt_vars:
            if vn not in seen_v:
                seen_v.add(vn)
                lines.append(f'    <value name="{_xml_attr(vn)}" />')

        lines.append(f'    <property name="timeout" value="{_xml_attr(timeout)}s" />')
        if sc.get("connect", "1") == "1":
            lines.append(f'    <gwconnect ip="{_xml_attr(comm_ip)}" port="{_xml_attr(comm_port)}" />')
        if send_pkt:
            lines.append(f'    <send encode="none" name="client" token="{_xml_attr(send_token)}" expr="{_xml_attr(send_expr)}" />')
        cond_edges = [e for e in out_edges if e.tag_type == "C" and e.condition_expr]
        else_edge = next((e for e in out_edges if e.tag_type == "C" and not e.condition_expr), None)
        if recv_pkt:
            lines.append(f'    <if cond="WAIT(RECV:STR:{_xml_attr(recv_len)}) == \'SOUND\'">')
            if sc.get("close", "1") == "1":
                lines.append("      <gwdisconnect />")
            if sc.get("async_stop", "0") == "1":
                lines.append(f'      <asyncstop type="none" timeout="{_xml_attr(async_timeout)}s" />')
            if else_edge:
                lines.append(f'      <goto next="#{_xml_attr(else_edge.target)}" />')
            lines.append("    </if>")
            lines.append(f'    <recv decode="none" name="client" token="{_xml_attr(recv_token)}" expr="{_xml_attr(recv_expr)}" />')
        if sc.get("close", "1") == "1":
            lines.append("    <gwdisconnect />")
        if sc.get("async_stop", "0") == "1":
            lines.append(f'    <asyncstop type="none" timeout="{_xml_attr(async_timeout)}s" />')
        if cond_edges:
            for idx, e in enumerate(cond_edges):
                cond_vxml = deotis_cond_escape(e.condition_expr)
                if idx == 0:
                    lines.append(f'    <if cond="{_xml_attr(cond_vxml)}">')
                else:
                    lines.append(f'      <elseif cond="{_xml_attr(cond_vxml)}" />')
                lines.append(f'      <goto next="#{_xml_attr(e.target)}" />')
            if else_edge:
                lines.append("      <else />")
                lines.append(f'      <goto next="#{_xml_attr(else_edge.target)}" />')
            lines.append("    </if>")
        elif else_edge:
            lines.append(f'    <goto next="#{_xml_attr(else_edge.target)}" />')
        elif next_edge:
            lines.append(f'    <goto next="#{_xml_attr(next_edge.target)}" />')

    elif tk == 15:  # INPUTVARIABLE4
        normal_vars = [v for v in node.variables if v.get("flag1") != "initValueNew"]
        init_vars = [v for v in node.variables if v.get("flag1") == "initValueNew"]
        for v in normal_vars:
            vname = v.get("name")
            if vname and (known_vars is None or vname in known_vars):
                lines.append(f'    <value name="{_xml_attr(vname)}" />')
        for v in normal_vars:
            if v.get("name"):
                lines.append(f'    <assign name="{_xml_attr(v["name"])}" expr="{_xml_attr(v.get("expr", ""))}" />')
        for v in init_vars:
            target_var = v.get("expr") or v.get("name") or ""
            if target_var:
                lines.append(f'    <value name="{_xml_attr(target_var)}" expr="" />')

        cond_edges = [e for e in out_edges if e.tag_type == "C" and e.condition_expr]
        else_edge = next((e for e in out_edges if e.tag_type == "C" and not e.condition_expr), None)
        if cond_edges:
            for idx, e in enumerate(cond_edges):
                cond_vxml = deotis_cond_escape(e.condition_expr)
                if idx == 0:
                    lines.append(f'    <if cond="{_xml_attr(cond_vxml)}">')
                else:
                    lines.append(f'      <elseif cond="{_xml_attr(cond_vxml)}" />')
                lines.append(f'      <goto next="#{_xml_attr(e.target)}" />')
            if else_edge:
                lines.append("      <else />")
                lines.append(f'      <goto next="#{_xml_attr(else_edge.target)}" />')
            lines.append("    </if>")
        elif else_edge:
            lines.append(f'    <goto next="#{_xml_attr(else_edge.target)}" />')
        elif next_edge:
            lines.append(f'    <goto next="#{_xml_attr(next_edge.target)}" />')

    else:
        # Generic fallback for rare node types (M1 preserves structure & next goto)
        user_vxml = node.common.get("itemAddUserVxml", "").strip()
        if user_vxml:
            lines.append(f"    {user_vxml}")
        if next_edge:
            lines.append(f'    <goto next="#{_xml_attr(next_edge.target)}" />')

    lines.append("  </form>")
    return "\n".join(lines)


def compile_scenario_to_vxml(
    parsed: ParsedScenario,
    uui_resolver: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
    packet_resolver: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
    known_vars: Optional[Set[str]] = None,
) -> Tuple[str, Dict[str, str]]:
    """Compile a ParsedScenario into full Deotis VXML 2.0 text + per-form lookup map."""
    outgoing = _extract_outgoing(parsed)
    exec_nodes = _reachable_order(parsed, outgoing)

    forms_map: Dict[str, str] = {}
    form_blocks: List[str] = []
    for node in exec_nodes:
        f_xml = compile_node_form(
            node=node,
            out_edges=outgoing.get(node.key, []),
            start_err_defaults=parsed.start_err_defaults,
            uui_resolver=uui_resolver,
            packet_resolver=packet_resolver,
            known_vars=known_vars,
        )
        forms_map[node.key] = f_xml
        form_blocks.append(f_xml)

    # Deotis always appends a sentinel `<form id="next" memory="false" />`
    form_blocks.append('  <form id="next" memory="false" />')

    full_vxml = (
        '<?xml version="1.0" encoding="euc-kr"?>\n'
        '<vxml version="2.0">\n'
        + "\n".join(form_blocks)
        + "\n</vxml>\n"
    )
    return full_vxml, forms_map


# =====================================================================
# Golden Test Normalizer & Comparator
# =====================================================================

def _canonicalize_element(el: ET.Element, ignore_oracle_placeholders: bool = True) -> Any:
    """Build deterministic structural AST representation ignoring whitespace/attr order."""
    attrs: Dict[str, str] = {}
    for k, v in sorted(el.attrib.items()):
        norm_v = v.strip()
        if ignore_oracle_placeholders and k == "expr" and (
            norm_v.startswith("__UUI_CODE_") or norm_v.startswith("__PACKET_")
        ):
            norm_v = "__ORACLE_RESOLVED__"
        attrs[k] = norm_v

    children = [_canonicalize_element(ch, ignore_oracle_placeholders) for ch in el]
    # Normalize duplicate <value name="..."/> declarations order inside a <form> (keep expr="" init values in place)
    if el.tag == "form":
        decl_vals = sorted(
            {c[1].get("name", "") for c in children if c[0] == "value" and "expr" not in c[1]}
        )
        non_decl_vals = [c for c in children if not (c[0] == "value" and "expr" not in c[1])]
        children = [("value", {"name": n}, []) for n in decl_vals] + non_decl_vals

    return (el.tag, attrs, children)


def _mask_oracle_expr_in_ref(ast_node: Any, compiled_node: Any) -> Tuple[Any, Any]:
    """Recursively mask Oracle-resolved expr attributes on <attach>/<send>/<recv>."""
    tag1, a1, ch1 = ast_node
    tag2, a2, ch2 = compiled_node
    if tag1 == tag2 and tag1 in ("attach", "send", "recv"):
        if a2.get("expr") == "__ORACLE_RESOLVED__":
            a1 = dict(a1)
            a1["expr"] = "__ORACLE_RESOLVED__"
    # At <form> level, strip <value name="..."/> declarations before comparing body structure
    if tag1 == "form" and tag2 == "form":
        ch1 = [c for c in ch1 if not (c[0] == "value" and "expr" not in c[1])]
        ch2 = [c for c in ch2 if not (c[0] == "value" and "expr" not in c[1])]
    if tag1 == tag2 and len(ch1) == len(ch2):
        n_ch1, n_ch2 = [], []
        for c1, c2 in zip(ch1, ch2):
            m1, m2 = _mask_oracle_expr_in_ref(c1, c2)
            n_ch1.append(m1)
            n_ch2.append(m2)
        return (tag1, a1, n_ch1), (tag2, a2, n_ch2)
    return (tag1, a1, ch1), (tag2, a2, ch2)


@dataclass
class GoldenFormResult:
    form_id: str
    status: str  # MATCH | MATCH_ORACLE_DEFERRED | DIFF | MISSING_IN_COMPILED | EXTRA_IN_COMPILED
    oracle_dependent: bool = False
    diff_lines: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "form_id": self.form_id,
            "status": self.status,
            "oracle_dependent": self.oracle_dependent,
            "diff_lines": self.diff_lines[:40],
        }


@dataclass
class GoldenTestResult:
    site_code: int
    scenario_code: int
    total_ref_forms: int
    total_compiled_forms: int
    exact_match_forms: int
    structural_match_forms: int
    oracle_deferred_forms: int
    diff_forms: int
    match_rate: float
    parse_error: Optional[str] = None
    forms: List[GoldenFormResult] = field(default_factory=list)
    unified_diff: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return {
            "site_code": self.site_code,
            "scenario_code": self.scenario_code,
            "file_name": f"{self.site_code}-{self.scenario_code}.vxml",
            "total_ref_forms": self.total_ref_forms,
            "total_compiled_forms": self.total_compiled_forms,
            "exact_match_forms": self.exact_match_forms,
            "structural_match_forms": self.structural_match_forms,
            "oracle_deferred_forms": self.oracle_deferred_forms,
            "diff_forms": self.diff_forms,
            "match_rate": self.match_rate,
            "parse_error": self.parse_error,
            "forms": [f.to_dict() for f in self.forms],
            "unified_diff": self.unified_diff[:16000],
        }


def compare_vxml_golden(
    site_code: int,
    scenario_code: int,
    reference_vxml_bytes: bytes,
    compiled_vxml_text: str,
    oracle_connected: bool = False,
) -> GoldenTestResult:
    """Compare DS original `.vxml` against compiled `.vxml` with AST normalization."""
    ref_text, _ = decode_wise_xml(reference_vxml_bytes)
    ref_clean = ref_text.lstrip("\ufeff").strip()

    try:
        ref_root = ET.fromstring(ref_clean)
    except Exception as exc:
        return GoldenTestResult(
            site_code=site_code,
            scenario_code=scenario_code,
            total_ref_forms=0,
            total_compiled_forms=0,
            exact_match_forms=0,
            structural_match_forms=0,
            oracle_deferred_forms=0,
            diff_forms=0,
            match_rate=0.0,
            parse_error=f"Reference VXML XML parse error: {exc}",
        )

    try:
        cmp_root = ET.fromstring(compiled_vxml_text.strip())
    except Exception as exc:
        return GoldenTestResult(
            site_code=site_code,
            scenario_code=scenario_code,
            total_ref_forms=len(ref_root.findall("form")),
            total_compiled_forms=0,
            exact_match_forms=0,
            structural_match_forms=0,
            oracle_deferred_forms=0,
            diff_forms=len(ref_root.findall("form")),
            match_rate=0.0,
            parse_error=f"Compiled VXML XML parse error: {exc}",
        )

    ref_forms = {f.attrib.get("id", ""): f for f in ref_root.findall("form")}
    cmp_forms = {f.attrib.get("id", ""): f for f in cmp_root.findall("form")}

    all_ids = list(dict.fromkeys(list(ref_forms.keys()) + list(cmp_forms.keys())))
    results: List[GoldenFormResult] = []
    exact_cnt = 0
    struct_cnt = 0
    oracle_def_cnt = 0
    diff_cnt = 0

    for fid in all_ids:
        rf = ref_forms.get(fid)
        cf = cmp_forms.get(fid)
        if rf is None:
            diff_cnt += 1
            results.append(GoldenFormResult(form_id=fid, status="EXTRA_IN_COMPILED"))
            continue
        if cf is None:
            diff_cnt += 1
            results.append(GoldenFormResult(form_id=fid, status="MISSING_IN_COMPILED"))
            continue

        r_raw = ET.tostring(rf, encoding="unicode")
        c_raw = ET.tostring(cf, encoding="unicode")
        has_oracle_placeholder = ("__UUI_CODE_" in c_raw) or ("__PACKET_" in c_raw)

        r_ast = _canonicalize_element(rf, ignore_oracle_placeholders=not oracle_connected)
        c_ast = _canonicalize_element(cf, ignore_oracle_placeholders=not oracle_connected)

        if r_ast == c_ast:
            exact_cnt += 1
            struct_cnt += 1
            results.append(GoldenFormResult(form_id=fid, status="MATCH"))
            continue

        if not oracle_connected and has_oracle_placeholder:
            r_masked, c_masked = _mask_oracle_expr_in_ref(r_ast, c_ast)
            if r_masked == c_masked:
                struct_cnt += 1
                oracle_def_cnt += 1
                results.append(
                    GoldenFormResult(form_id=fid, status="MATCH_ORACLE_DEFERRED", oracle_dependent=True)
                )
                continue

        diff_cnt += 1
        dlines = list(
            difflib.unified_diff(
                r_raw.splitlines(),
                c_raw.splitlines(),
                fromfile=f"DS:{site_code}-{scenario_code}.vxml#form-{fid}",
                tofile=f"Compiled:{site_code}-{scenario_code}.vxml#form-{fid}",
                lineterm="",
            )
        )
        results.append(
            GoldenFormResult(
                form_id=fid,
                status="DIFF",
                oracle_dependent=has_oracle_placeholder,
                diff_lines=dlines,
            )
        )

    total = max(1, len(ref_forms))
    match_rate = round((struct_cnt / total) * 100.0, 2)

    udiff = "\n".join(
        difflib.unified_diff(
            ref_clean.splitlines(),
            compiled_vxml_text.strip().splitlines(),
            fromfile=f"DS/{site_code}-{scenario_code}.vxml",
            tofile=f"Compiled/{site_code}-{scenario_code}.vxml",
            lineterm="",
        )
    )

    return GoldenTestResult(
        site_code=site_code,
        scenario_code=scenario_code,
        total_ref_forms=len(ref_forms),
        total_compiled_forms=len(cmp_forms),
        exact_match_forms=exact_cnt,
        structural_match_forms=struct_cnt,
        oracle_deferred_forms=oracle_def_cnt,
        diff_forms=diff_cnt,
        match_rate=match_rate,
        forms=results,
        unified_diff=udiff,
    )
