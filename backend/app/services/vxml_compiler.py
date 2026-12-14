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
    return escape(val, {'"': "&quot;", "\r": "&#xD;", "\n": "&#xA;"})


def _bargein_bool(val: str, default: str = "false") -> str:
    if val == "1" or val.lower() == "true":
        return "true"
    if val == "0" or val.lower() == "false":
        return "false"
    return default


def _format_time_cond(tag_value: str) -> str:
    digits = tag_value.strip()
    if len(digits) == 8:
        return f"{digits[:4]}-{digits[4:]}"
    return digits


def _render_voice_items(
    voices: List[VoiceRef],
    indent: str,
    bargein_switch: Optional[str] = None,
    bargein_dtmf: Optional[str] = None,
    async_mode: bool = False,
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
        if sub_up == "VOC_VAR":
            # Dynamic vox filename stored in a variable — renders as <audio type="vox" />, no <value/> decl
            vname = v.var_name or v.file_path.split("-", 1)[0].strip()
            if vname:
                attrs = [f'src="{_xml_attr(vname)}"', 'type="vox"']
                if bargein_switch is not None:
                    attrs.append(f'bargeinswitch="{bargein_switch}"')
                if bargein_dtmf is not None:
                    attrs.append(f'bargeindtmf="{bargein_dtmf}"')
                if async_mode:
                    attrs.append('mode="async"')
                lines.append(f"{indent}<audio {' '.join(attrs)} />")
            continue
        if sub_up == "VARIABLE" or (v.kind.lower() != "file" and v.var_name):
            vname = v.var_name or v.file_path.split("--")[0]
            if vname:
                if vname not in sayas_vars:
                    sayas_vars.append(vname)
                sclass = v.kind.lower() or "text"
                s_attrs = [f'class="{_xml_attr(sclass)}"']
                if v.front:
                    s_attrs.append(f'front="{_xml_attr(v.front)}"')
                if v.back:
                    s_attrs.append(f'back="{_xml_attr(v.back)}"')
                lines.append(f"{indent}<sayas {' '.join(s_attrs)}>")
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
        if async_mode:
            attrs.append('mode="async"')
        lines.append(f"{indent}<audio {' '.join(attrs)} />")
    return lines, sayas_vars


def _render_audio_tags(
    voices: List[VoiceRef],
    indent: str,
    bargein_switch: Optional[str] = None,
    bargein_dtmf: Optional[str] = None,
    async_mode: bool = False,
) -> List[str]:
    lines, _ = _render_voice_items(
        voices,
        indent,
        bargein_switch=bargein_switch,
        bargein_dtmf=bargein_dtmf,
        async_mode=async_mode,
    )
    return lines


_DEOTIS_KEYWORDS: Set[str] = {
    "and", "or", "not", "true", "false", "null", "day", "time", "dnis",
    "ANI", "DNIS", "DATE", "TIME", "CALLDATA", "DIGIT_STOPREASON", "WAIT",
    "RECV", "STR", "FIX", "SOUND", "TIMEOUT", "MOBILEDATA",
    "MACHINECODE", "SMARTARSCONNECTED",
    # Deotis built-in string/utility functions
    "MID", "LEFT", "RIGHT", "TRIM", "LTRIM", "RTRIM", "LEN", "LENGTH",
    "GETINI", "REPLACE", "SUBSTR", "SUBSTRING", "INSTR", "INDEXOF",
    "UPPER", "LOWER", "DIGITS", "TOUPPER", "TOLOWER", "FORMAT",
}


def _collect_vars_from_expr(expr: str, known_vars: Optional[Set[str]] = None) -> List[str]:
    """Extract variable identifiers from Deotis expressions, filtering builtins & known_vars."""
    stripped = re.sub(r"'[^']*'", " ", expr)
    tokens = re.findall(r"\b[a-zA-Z_][a-zA-Z0-9_]*\b", stripped)
    seen: List[str] = []
    for t in tokens:
        if t in _DEOTIS_KEYWORDS or t.upper() in _DEOTIS_KEYWORDS:
            continue
        if known_vars is not None and t not in known_vars:
            continue
        if t not in seen:
            seen.append(t)
    return seen


def _extract_vars_from_packed_expr(expr: str, token: str, known_vars: Optional[Set[str]]) -> List[str]:
    """Extract variable tokens from `NNNN:val|NNNN:val` UUI/Packet expressions."""
    if not expr or not known_vars:
        return []
    sep = token or "|"
    found: List[str] = []
    for seg in expr.split(sep):
        if ":" in seg:
            _, val = seg.split(":", 1)
            val = val.strip()
            if val in known_vars and val not in found:
                found.append(val)
    return found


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
    """Return executable nodes reachable from START4 in Deotis recursive DFS traversal order."""
    nmap = parsed.node_map
    if not parsed.start_key or parsed.start_key not in nmap:
        return [n for n in parsed.nodes if not n.is_memo and n.tablekind not in (0, 14)]

    visited: Set[str] = {parsed.start_key}
    order: List[ScenarioNode] = []

    def _dfs(curr: str) -> None:
        for e in outgoing.get(curr, []):
            nxt = e.target
            if nxt in nmap and nxt not in visited:
                visited.add(nxt)
                node = nmap[nxt]
                if not node.is_memo and node.tablekind not in (0, 14):
                    order.append(node)
                _dfs(nxt)

    _dfs(parsed.start_key)
    return order


def _goto_tag(target_key: str, indent: str, node_map: Optional[Dict[str, ScenarioNode]] = None) -> str:
    """Emit `<goto next="#id" />` or `<goto link="@file.vxml#idx" />` for LINKCOMPONENT4 targets."""
    if node_map:
        tgt = node_map.get(target_key)
        if tgt is not None and tgt.tablekind == 14 and tgt.link_component:
            sfile = tgt.link_component.get("scenario_file", "")
            cidx = tgt.link_component.get("component_index", "")
            if sfile:
                link_val = f"@{sfile}#{cidx}" if cidx else f"@{sfile}"
                return f'{indent}<goto link="{_xml_attr(link_val)}" />'
    return f'{indent}<goto next="#{_xml_attr(target_key)}" />'


def compile_node_form(
    node: ScenarioNode,
    out_edges: List[ScenarioEdge],
    start_err_defaults: Dict[str, str],
    uui_resolver: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
    packet_resolver: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
    known_vars: Optional[Set[str]] = None,
    node_map: Optional[Dict[str, ScenarioNode]] = None,
) -> str:
    """Compile a single Deotis node into its VXML 2.0 `<form id="...">` XML block."""
    memory = "true" if node.common.get("itemLocationMemory") == "1" else "false"
    lines: List[str] = [f'  <form id="{_xml_attr(node.key)}" memory="{memory}">']

    # Optional XML comment from memo (XML 1.0 forbids '--' anywhere and trailing '-' before '-->')
    if node.memo:
        safe_memo = node.memo
        while "--" in safe_memo:
            safe_memo = safe_memo.replace("--", "- -")
        if safe_memo.endswith("-"):
            safe_memo = f"{safe_memo} "
        lines.append(f"    <!--{safe_memo}-->")

    # Universal Deotis <servicecode ... /> tag whenever COMMON/itemservicecode is set
    svc_code = (node.common.get("itemservicecode") or "").strip()
    if svc_code:
        svc_name = node.common.get("itemservicename", "")
        trace = (node.common.get("itemCTILink", "false") or "false").lower()
        svc_dn = node.common.get("itemDN", "")
        svc_ani = node.common.get("itemANI", "")
        svc_dig = node.common.get("itemDigitAtService", "")
        raw_rsn = (node.common.get("itemReasonAtService") or "0").strip()
        svc_rsn = str(int(raw_rsn) + 1) if raw_rsn.isdigit() else (raw_rsn or "1")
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
        async_mode = pv.get("Async", "0") == "1"
        pv_voices = [v for v in node.voices if v.source_field == "SelectVoice"]
        audio_lines, sayas_vars = _render_voice_items(
            pv_voices, "      ", bargein_switch=bs, bargein_dtmf=bd, async_mode=async_mode
        )
        for sv in sayas_vars:
            lines.append(f'    <value name="{_xml_attr(sv)}" />')
        if audio_lines:
            lines.append(f'    <block clear="{clear}">')
            lines.extend(audio_lines)
            lines.append("    </block>")
        else:
            lines.append(f'    <block clear="{clear}" />')
        if next_edge:
            lines.append(_goto_tag(next_edge.target, "    ", node_map))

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
        async_mode = pv.get("Async", "0") == "1"

        pv_voices = [v for v in node.voices if v.source_field == "SelectVoice"]
        audio_lines, sayas_vars = _render_voice_items(
            pv_voices, "        ", bargein_switch=bs, bargein_dtmf=bd, async_mode=async_mode
        )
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
        time_edge = None
        else_edge = None
        for e in out_edges:
            if e.tag_type == "D":
                tv_up = e.tag_value.upper()
                if not e.tag_value:
                    else_edge = e
                elif tv_up == "OVER":
                    over_edge = e
                elif tv_up == "TIME":
                    time_edge = e
                else:
                    tgt_node = node_map.get(e.target) if node_map else None
                    if tgt_node is not None and tgt_node.tablekind == 14 and tgt_node.link_component:
                        sfile = tgt_node.link_component.get("scenario_file", "")
                        cidx = tgt_node.link_component.get("component_index", "")
                        if sfile:
                            link_val = f"@{sfile}#{cidx}" if cidx else f"@{sfile}"
                            lines.append(f'    <choice dtmf="{_xml_attr(e.tag_value)}" link="{_xml_attr(link_val)}" />')
                            continue
                    lines.append(f'    <choice dtmf="{_xml_attr(e.tag_value)}" next="#{_xml_attr(e.target)}" />')

        # Inherit ERR prompts from START4/ERR:
        # - <nomatch> inherits START4's ErrInput/ErrTimeOver/ErrCountOver when node has no custom ErrInput.
        # - <noinput> uses node's ErrTimeOver (and only node's ErrCountOver if custom ErrTimeOver set).
        has_custom_input_err = bool(err.get("ErrInput"))
        has_custom_time_err = bool(err.get("ErrTimeOver"))
        err_input_raw = err.get("ErrInput") or start_err_defaults.get("ErrInput") or ""
        err_time_noinput_raw = err.get("ErrTimeOver") or start_err_defaults.get("ErrTimeOver") or ""
        err_time_nomatch_raw = (
            (err.get("ErrTimeOver") or "")
            if has_custom_input_err
            else (start_err_defaults.get("ErrTimeOver") or "")
        )
        err_count_raw = err.get("ErrCountOver") or start_err_defaults.get("ErrCountOver") or ""

        err_input_v = parse_select_voice(err_input_raw, "ErrInput")
        err_time_noinput_v = parse_select_voice(err_time_noinput_raw, "ErrTimeOver")
        err_time_nomatch_v = parse_select_voice(err_time_nomatch_raw, "ErrTimeOver")
        err_count_v = parse_select_voice(err_count_raw, "ErrCountOver")
        last_bargein = _bargein_bool(err.get("ErrLastBargein", start_err_defaults.get("ErrLastBargein", "0")), "false")
        end_action = _goto_tag(over_edge.target, "        ", node_map) if over_edge else "        <disconnect />"

        # <nomatch> is emitted iff ErrInput is present (node or START4)
        if err_input_v:
            lines.append("    <nomatch>")
            lines.append("      <repromptend>")
            lines.extend(_render_audio_tags(err_count_v, "        ", bargein_dtmf=last_bargein))
            lines.append(end_action)
            lines.append("      </repromptend>")
            if err_time_nomatch_v:
                lines.append("      <if cond=\"DIGIT_STOPREASON == 'TIMEOUT'\">")
                lines.extend(_render_audio_tags(err_time_nomatch_v, "        "))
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
        lines.extend(_render_audio_tags(err_time_noinput_v, "      "))
        if time_edge:
            lines.append(_goto_tag(time_edge.target, "      ", node_map))
        else:
            lines.append("      <reprompt />")
        lines.append("    </noinput>")

        if else_edge:
            lines.append(_goto_tag(else_edge.target, "    ", node_map))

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
        async_mode = pv.get("Async", "0") == "1"
        var_name = inp.get("VarName", "")

        pv_voices = [v for v in node.voices if v.source_field == "SelectVoice"]
        audio_lines, sayas_vars = _render_voice_items(
            pv_voices, "          ", bargein_switch=bs, bargein_dtmf=bd, async_mode=async_mode
        )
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

        has_custom_input_err = bool(err.get("ErrInput"))
        has_custom_time_err = bool(err.get("ErrTimeOver"))
        err_input_raw = err.get("ErrInput") or start_err_defaults.get("ErrInput") or ""
        err_time_noinput_raw = err.get("ErrTimeOver") or start_err_defaults.get("ErrTimeOver") or ""
        err_time_nomatch_raw = (
            (err.get("ErrTimeOver") or "")
            if has_custom_input_err
            else (start_err_defaults.get("ErrTimeOver") or "")
        )
        err_count_raw = err.get("ErrCountOver") or start_err_defaults.get("ErrCountOver") or ""
        err_input_v = parse_select_voice(err_input_raw, "ErrInput")
        err_time_noinput_v = parse_select_voice(err_time_noinput_raw, "ErrTimeOver")
        err_time_nomatch_v = parse_select_voice(err_time_nomatch_raw, "ErrTimeOver")
        err_count_v = parse_select_voice(err_count_raw, "ErrCountOver")
        last_bargein = _bargein_bool(err.get("ErrLastBargein", start_err_defaults.get("ErrLastBargein", "0")), "false")

        over_edge = None
        time_edge = None
        digit_edges: List[ScenarioEdge] = []
        filled_edge: Optional[ScenarioEdge] = None
        for e in out_edges:
            if e.tag_type == "N":
                filled_edge = e
            elif e.tag_type == "D":
                tv_up = e.tag_value.upper()
                if not e.tag_value:
                    filled_edge = e
                elif tv_up == "OVER":
                    over_edge = e
                elif tv_up == "TIME":
                    time_edge = e
                else:
                    digit_edges.append(e)

        end_action = _goto_tag(over_edge.target, "        ", node_map) if over_edge else "        <disconnect />"

        lines.append("    <noinput>")
        lines.append("      <repromptend>")
        if (not has_custom_time_err or bool(err.get("ErrCountOver"))) and err_count_v:
            lines.extend(_render_audio_tags(err_count_v, "        ", bargein_dtmf=last_bargein))
        lines.append(end_action)
        lines.append("      </repromptend>")
        lines.extend(_render_audio_tags(err_time_noinput_v, "      "))
        if time_edge:
            lines.append(_goto_tag(time_edge.target, "      ", node_map))
        else:
            lines.append("      <reprompt />")
        lines.append("    </noinput>")

        for de in digit_edges:
            lines.append(f"    <if cond=\"DIGITS() == '{_xml_attr(de.tag_value)}'\">")
            lines.append(_goto_tag(de.target, "      ", node_map))
            lines.append("    </if>")

        if err_input_v:
            lines.append("    <nomatch>")
            lines.append("      <repromptend>")
            lines.extend(_render_audio_tags(err_count_v, "        ", bargein_dtmf=last_bargein))
            lines.append(end_action)
            lines.append("      </repromptend>")
            if err_time_nomatch_v:
                lines.append("      <if cond=\"DIGIT_STOPREASON == 'TIMEOUT'\">")
                lines.extend(_render_audio_tags(err_time_nomatch_v, "        "))
                lines.append("        <else />")
                lines.extend(_render_audio_tags(err_input_v, "        "))
                lines.append("      </if>")
            lines.append("      <reprompt />")
            lines.append("    </nomatch>")

        lines.append("    <filled>")
        lines.append(f'      <assign name="{_xml_attr(var_name)}" expr="inputdigit" />')
        if filled_edge:
            lines.append(_goto_tag(filled_edge.target, "      ", node_map))
        lines.append("    </filled>")

    elif tk == 4:  # FLOWDNIS4
        lines.append('    <var name="dnis" />')
        lines.append('    <assign name="ctievent" expr="dnis" />')
        lines.append("    <block>")
        val_edges = [e for e in out_edges if e.tag_type == "S" and e.tag_value]
        else_edges = [e for e in out_edges if e.tag_type == "S" and not e.tag_value]
        else_edge = else_edges[-1] if else_edges else None
        if val_edges:
            for idx, e in enumerate(val_edges):
                if idx == 0:
                    lines.append(f'      <if cond="dnis == \'{_xml_attr(e.tag_value)}\'">')
                else:
                    lines.append(f'        <elseif cond="dnis == \'{_xml_attr(e.tag_value)}\'" />')
                lines.append(_goto_tag(e.target, "        ", node_map))
            if else_edge:
                lines.append("        <else />")
                lines.append(_goto_tag(else_edge.target, "        ", node_map))
            lines.append("      </if>")
        elif else_edge:
            lines.append(_goto_tag(else_edge.target, "      ", node_map))
        lines.append("    </block>")

    elif tk == 5:  # CALLEND4
        pv = node.properties.get("PLAYVOICE", {})
        clear = _bargein_bool(pv.get("ClearDTMF", "0"), "false")
        async_mode = pv.get("Async", "0") == "1"
        pv_voices = [v for v in node.voices if v.source_field == "SelectVoice"]
        audio_lines, sayas_vars = _render_voice_items(
            pv_voices, "        ", bargein_switch="false", bargein_dtmf="true", async_mode=async_mode
        )
        for sv in sayas_vars:
            lines.append(f'    <value name="{_xml_attr(sv)}" />')
        lines.append("    <block>")
        if audio_lines:
            lines.append(f'      <block clear="{clear}">')
            lines.extend(audio_lines)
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

        pv = node.properties.get("PLAYVOICE", {})
        clear = _bargein_bool(pv.get("ClearDTMF", "0"), "false")
        async_mode = pv.get("Async", "0") == "1"
        pv_voices = [v for v in node.voices if v.source_field == "SelectVoice"]
        audio_lines, sayas_vars = _render_voice_items(
            pv_voices, "        ", bargein_switch="false", bargein_dtmf="true", async_mode=async_mode
        )

        uui_expr = ""
        uui_vars: List[str] = []
        if pop_data and uui_resolver:
            resolved = uui_resolver(pop_data)
            if resolved:
                uui_expr = resolved.get("expr", "")
                uui_vars = list(resolved.get("vars", []))
                if not uui_vars:
                    uui_vars = _extract_vars_from_packed_expr(uui_expr, uui_token, known_vars)
        elif pop_data:
            uui_expr = f"__UUI_CODE_{pop_data}__"

        decl_seen: List[str] = []
        def _add_decl(vn: str) -> None:
            if vn and vn not in decl_seen:
                decl_seen.append(vn)
                lines.append(f'    <value name="{_xml_attr(vn)}" />')

        if pop_data:
            _add_decl("uui")
        if dn and not dn.isdigit():
            _add_decl(dn)
        if acd and not acd.isdigit():
            _add_decl(acd)
        for vname in uui_vars:
            _add_decl(vname)
        for sv in sayas_vars:
            _add_decl(sv)

        lines.append("    <block>")
        if audio_lines:
            lines.append(f'      <block clear="{clear}">')
            lines.extend(audio_lines)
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
        t_attrs.append('attach="uui"')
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
        else_edges = [e for e in out_edges if e.tag_type == "A" and not e.tag_value]
        else_edge = else_edges[-1] if else_edges else None
        if val_edges:
            for idx, e in enumerate(val_edges):
                if idx == 0:
                    lines.append(f'    <if cond="day == \'{_xml_attr(e.tag_value)}\'">')
                else:
                    lines.append(f'      <elseif cond="day == \'{_xml_attr(e.tag_value)}\'" />')
                lines.append(_goto_tag(e.target, "      ", node_map))
            if else_edge:
                lines.append("      <else />")
                lines.append(_goto_tag(else_edge.target, "      ", node_map))
            lines.append("    </if>")
        elif else_edge:
            lines.append(_goto_tag(else_edge.target, "    ", node_map))

    elif tk == 9:  # FLOWTIME4 (branch conditions in <Link Tag="T|idx|HHMMHHMM">)
        val_edges = [e for e in out_edges if e.tag_type == "T" and e.tag_value]
        else_edges = [e for e in out_edges if e.tag_type == "T" and not e.tag_value]
        else_edge = else_edges[-1] if else_edges else None
        lines.append("    <block>")
        if val_edges:
            for idx, e in enumerate(val_edges):
                trange = _format_time_cond(e.tag_value)
                if idx == 0:
                    lines.append(f'      <if cond="time == \'{_xml_attr(trange)}\'">')
                else:
                    lines.append(f'        <elseif cond="time == \'{_xml_attr(trange)}\'" />')
                lines.append(_goto_tag(e.target, "        ", node_map))
            if else_edge:
                lines.append("        <else />")
                lines.append(_goto_tag(else_edge.target, "        ", node_map))
            lines.append("      </if>")
        elif else_edge:
            lines.append(_goto_tag(else_edge.target, "      ", node_map))
        lines.append("    </block>")

    elif tk == 10:  # LINKSCENARIO4
        target_vxml = node.link_scenario or ""
        lines.append(f'    <link next="{_xml_attr(target_vxml)}" />')
        if next_edge:
            lines.append(_goto_tag(next_edge.target, "    ", node_map))

    elif tk == 11:  # FLOWCONDITION4
        cond_edges = [e for e in out_edges if e.tag_type == "C" and e.condition_expr]
        else_edges = [e for e in out_edges if e.tag_type == "C" and not e.condition_expr]
        else_edge = else_edges[-1] if else_edges else None
        declared: List[str] = []
        for e in cond_edges:
            for v in _collect_vars_from_expr(e.condition_expr, known_vars):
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
                lines.append(_goto_tag(e.target, "      ", node_map))
            if else_edge:
                lines.append("      <else />")
                lines.append(_goto_tag(else_edge.target, "      ", node_map))
            lines.append("    </if>")
        elif else_edge:
            lines.append(_goto_tag(else_edge.target, "    ", node_map))

    elif tk == 13:  # SERVERTCPIP4
        sc = node.server_comm or {}
        send_pkt = sc.get("send_packet") or {}
        recv_pkt = sc.get("recv_packet") or {}
        timeout = sc.get("timeout", "15") or "15"
        send_token = sc.get("send_token", "|") or "|"
        recv_token = sc.get("recv_token", "|") or "|"
        recv_len_mode = "FIX" if sc.get("recv_length_type") == "2" else "STR"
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

        cond_edges = [e for e in out_edges if e.tag_type == "C" and e.condition_expr]
        else_edges = [e for e in out_edges if e.tag_type == "C" and not e.condition_expr]
        else_edge = else_edges[-1] if else_edges else None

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
        if recv_pkt:
            lines.append(f'    <if cond="WAIT(RECV:{recv_len_mode}:{_xml_attr(recv_len)}) == \'SOUND\'">')
            if sc.get("close", "1") == "1":
                lines.append("      <gwdisconnect />")
            if sc.get("async_stop", "0") == "1":
                lines.append(f'      <asyncstop type="none" timeout="{_xml_attr(async_timeout)}s" />')
            if else_edge:
                lines.append(_goto_tag(else_edge.target, "      ", node_map))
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
                lines.append(_goto_tag(e.target, "      ", node_map))
            if else_edge:
                lines.append("      <else />")
                lines.append(_goto_tag(else_edge.target, "      ", node_map))
            lines.append("    </if>")
        elif else_edge:
            lines.append(_goto_tag(else_edge.target, "    ", node_map))
        elif next_edge:
            lines.append(_goto_tag(next_edge.target, "    ", node_map))

    elif tk == 15:  # INPUTVARIABLE4
        normal_vars = [v for v in node.variables if v.get("flag1") != "initValueNew"]
        init_vars = [v for v in node.variables if v.get("flag1") == "initValueNew"]
        declared_iv: List[str] = []
        for v in normal_vars:
            vname = v.get("name")
            if vname and (known_vars is None or vname in known_vars) and vname not in declared_iv:
                declared_iv.append(vname)
            # Declare RHS only when expr is a bare variable name (not wrapped in TRIM/MID/plus)
            rhs_expr = (v.get("expr") or "").strip()
            if (
                rhs_expr
                and re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]*", rhs_expr)
                and rhs_expr not in _DEOTIS_KEYWORDS
                and rhs_expr.upper() not in _DEOTIS_KEYWORDS
                and ((known_vars is not None and rhs_expr in known_vars) or (known_vars is None and v.get("flag2") == "0"))
                and rhs_expr not in declared_iv
            ):
                declared_iv.append(rhs_expr)
        cond_edges = [e for e in out_edges if e.tag_type == "C" and e.condition_expr]
        else_edges = [e for e in out_edges if e.tag_type == "C" and not e.condition_expr]
        else_edge = else_edges[-1] if else_edges else None

        for vn in declared_iv:
            lines.append(f'    <value name="{_xml_attr(vn)}" />')
        for v in normal_vars:
            if v.get("name"):
                vname = v["name"]
                vexpr = v.get("expr", "")
                op_tag = "append" if v.get("flag1") == "append" else "assign"
                pm = re.fullmatch(r"(plus|minus)\(([^)]+)\)", vexpr.strip()) if op_tag == "assign" else None
                if pm:
                    fn_attr, fn_arg = pm.group(1), pm.group(2).strip()
                    lines.append(
                        f'    <assign name="{_xml_attr(vname)}" {fn_attr}="{_xml_attr(vname)},{_xml_attr(fn_arg)}" />'
                    )
                else:
                    lines.append(f'    <{op_tag} name="{_xml_attr(vname)}" expr="{_xml_attr(vexpr)}" />')
        for v in init_vars:
            target_var = v.get("expr") or v.get("name") or ""
            if target_var:
                lines.append(f'    <value name="{_xml_attr(target_var)}" expr="" />')

        if cond_edges:
            for idx, e in enumerate(cond_edges):
                cond_vxml = deotis_cond_escape(e.condition_expr)
                if idx == 0:
                    lines.append(f'    <if cond="{_xml_attr(cond_vxml)}">')
                else:
                    lines.append(f'      <elseif cond="{_xml_attr(cond_vxml)}" />')
                lines.append(_goto_tag(e.target, "      ", node_map))
            if else_edge:
                lines.append("      <else />")
                lines.append(_goto_tag(else_edge.target, "      ", node_map))
            lines.append("    </if>")
        elif else_edge:
            lines.append(_goto_tag(else_edge.target, "    ", node_map))
        elif next_edge:
            lines.append(_goto_tag(next_edge.target, "    ", node_map))

    elif tk == 38:  # INPUTVXML4
        raw_uv = (node.user_vxml if node.user_vxml is not None else node.common.get("itemAddUserVxml", "")).strip()
        if raw_uv:
            for uv_line in raw_uv.splitlines():
                lines.append(f"    {uv_line}")
        if next_edge:
            lines.append(_goto_tag(next_edge.target, "    ", node_map))

    elif tk == 45:  # PLAYMOBILE4
        mp = node.mobile_play or {}
        pv = node.properties.get("PLAYVOICE", {})
        clear = _bargein_bool(pv.get("ClearDTMF", "0"), "false")
        bs = _bargein_bool(pv.get("BargeinSwitch", "0"), "false")
        bd = _bargein_bool(pv.get("BargeinDTMF", "1"), "true")
        async_mode = pv.get("Async", "0") == "1"
        pv_voices = [v for v in node.voices if v.source_field == "SelectVoice"]
        audio_lines, sayas_vars = _render_voice_items(
            pv_voices, "      ", bargein_switch=bs, bargein_dtmf=bd, async_mode=async_mode
        )
        for sv in sayas_vars:
            lines.append(f'    <value name="{_xml_attr(sv)}" />')
        tpl = mp.get("template_file", "")
        if tpl:
            lines.append(f'    <mobile src="{_xml_attr(tpl)}" />')
        if audio_lines:
            lines.append(f'    <block clear="{clear}">')
            lines.extend(audio_lines)
            lines.append("    </block>")
        else:
            lines.append(f'    <block clear="{clear}" />')
        if next_edge:
            lines.append(_goto_tag(next_edge.target, "    ", node_map))

    elif tk == 46:  # SERVERMOBILE4
        ms = node.mobile_server or {}
        recv_pkt = ms.get("recv_packet") or {}
        timeout = ms.get("timeout", "60") or "60"
        recv_token = ms.get("recv_token", "|") or "|"
        recv_expr = f"__PACKET_{recv_pkt.get('packet_code', '')}__"
        pkt_vars: List[str] = []
        if packet_resolver and recv_pkt.get("packet_code"):
            rr = packet_resolver(recv_pkt["packet_code"])
            if rr:
                recv_expr = rr.get("expr", recv_expr)
                pkt_vars.extend(rr.get("vars", []))
                if not pkt_vars:
                    pkt_vars.extend(_extract_vars_from_packed_expr(recv_expr, recv_token, known_vars))

        cond_edges = [e for e in out_edges if e.tag_type == "C" and e.condition_expr]
        else_edges = [e for e in out_edges if e.tag_type == "C" and not e.condition_expr]
        else_edge = else_edges[-1] if else_edges else None

        seen_v: Set[str] = set()
        for vn in pkt_vars:
            if vn not in seen_v:
                seen_v.add(vn)
                lines.append(f'    <value name="{_xml_attr(vn)}" />')

        lines.append(f'    <property name="timeout" value="{_xml_attr(timeout)}s" />')
        if ms.get("async_stop", "0") == "1":
            lines.append('    <if cond="WAIT(MOBILEDATA)">')
            lines.append("      <asyncstop />")
            lines.append("    </if>")
        if recv_pkt:
            lines.append(f'    <recv name="mobiledata" token="{_xml_attr(recv_token)}" expr="{_xml_attr(recv_expr)}" />')
        if cond_edges:
            for idx, e in enumerate(cond_edges):
                cond_vxml = deotis_cond_escape(e.condition_expr)
                if idx == 0:
                    lines.append(f'    <if cond="{_xml_attr(cond_vxml)}">')
                else:
                    lines.append(f'      <elseif cond="{_xml_attr(cond_vxml)}" />')
                lines.append(_goto_tag(e.target, "      ", node_map))
            if else_edge:
                lines.append("      <else />")
                lines.append(_goto_tag(else_edge.target, "      ", node_map))
            lines.append("    </if>")
        elif else_edge:
            lines.append(_goto_tag(else_edge.target, "    ", node_map))
        elif next_edge:
            lines.append(_goto_tag(next_edge.target, "    ", node_map))

    else:
        # Generic fallback for rare node types (preserves UserVxml & next goto)
        user_vxml = node.common.get("itemAddUserVxml", "").strip()
        if user_vxml:
            lines.append(f"    {user_vxml}")
        if next_edge:
            lines.append(_goto_tag(next_edge.target, "    ", node_map))

    lines.append("  </form>")
    return "\n".join(lines)


def find_unresolved_vxml_references(
    parsed: ParsedScenario,
    compiled_vxml: str,
    uui_resolver: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
    packet_resolver: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
) -> List[str]:
    """Detect unresolved UUI/Packet codes or placeholder tokens in compiled VXML that would break live IVR."""
    issues: List[str] = []
    outgoing = _extract_outgoing(parsed)
    exec_nodes = _reachable_order(parsed, outgoing)

    for node in exec_nodes:
        tk = node.tablekind
        if tk == 6:  # CALLTRANS4
            pop_data = ((node.transfer_info or {}).get("pop_data") or "").strip()
            if pop_data:
                resolved = uui_resolver(pop_data) if uui_resolver else None
                if not resolved or not (resolved.get("expr") or "").strip():
                    issues.append(
                        f"노드 #{node.key} (콜전환): 미등록 UUI 코드 '{pop_data}' — 상담사 팝업 UUI 누락 위험"
                    )
        elif tk == 13:  # SERVERTCPIP4
            sc = node.server_comm or {}
            for role_lbl, pkt_key in (("송신", "send_packet"), ("수신", "recv_packet")):
                pkt = sc.get(pkt_key) or {}
                pcode = str(pkt.get("packet_code") or "").strip()
                if pcode:
                    resolved = packet_resolver(pcode) if packet_resolver else None
                    if not resolved or not (resolved.get("expr") or "").strip():
                        issues.append(
                            f"노드 #{node.key} (서버통신): 미등록 {role_lbl} 전문 코드 '{pcode}' — 더미 전문/IP 생성 위험"
                        )
        elif tk == 46:  # SERVERMOBILE4
            ms = node.mobile_server or {}
            recv_pkt = ms.get("recv_packet") or {}
            pcode = str(recv_pkt.get("packet_code") or "").strip()
            if pcode:
                resolved = packet_resolver(pcode) if packet_resolver else None
                if not resolved or not (resolved.get("expr") or "").strip():
                    issues.append(
                        f"노드 #{node.key} (모바일수신): 미등록 수신 전문 코드 '{pcode}' — 더미 전문 생성 위험"
                    )

    if not issues:
        for m in re.finditer(r"__(PACKET|UUI_CODE)_([^\"<>\s]+)__", compiled_vxml or ""):
            kind_lbl = "전문" if m.group(1) == "PACKET" else "UUI"
            issues.append(f"컴파일된 VXML에 미해결 {kind_lbl} 플레이스홀더({m.group(0)})가 남아 있습니다.")

    return issues


def compile_scenario_to_vxml(
    parsed: ParsedScenario,
    uui_resolver: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
    packet_resolver: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
    known_vars: Optional[Set[str]] = None,
) -> Tuple[str, Dict[str, str]]:
    """Compile a ParsedScenario into full Deotis VXML 2.0 text + per-form lookup map."""
    outgoing = _extract_outgoing(parsed)
    exec_nodes = _reachable_order(parsed, outgoing)
    nmap = parsed.node_map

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
            node_map=nmap,
        )
        forms_map[node.key] = f_xml
        form_blocks.append(f_xml)

    # Deotis appends sentinel `<form id="next" memory="false" />`; when the last DFS form is
    # PLAYVOICE4 or PLAYMOBILE4 with a next edge, Deotis carries its trailing `<goto>` into `<form id="next">`.
    next_sentinel = '  <form id="next" memory="false" />'
    if exec_nodes and exec_nodes[-1].tablekind in (1, 45):
        last_edges = outgoing.get(exec_nodes[-1].key, [])
        last_next = next((e for e in last_edges if e.tag_type == "N"), last_edges[0] if last_edges else None)
        if last_next:
            next_sentinel = (
                '  <form id="next" memory="false">\n'
                f'{_goto_tag(last_next.target, "    ", nmap)}\n'
                "  </form>"
            )
    form_blocks.append(next_sentinel)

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
