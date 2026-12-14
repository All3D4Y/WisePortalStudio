"""Lossless Deotis WISEPORTAL `.xml` round-trip serializer & edit preview engine.

Design goals:
1. Pure domain module completely decoupled from UI shell / transport layers.
2. Preserves 100% of untouched XML elements, attributes, coordinates, `<Point>` routing
   bends, vendor typos (`<CALLTANS>`), and legacy metadata when editing a scenario graph.
3. Generates authentic Deotis-compliant `<table>`, `<Components>`, and `<Link>` structures
   for newly added or modified nodes across all 19 real-world `tablekind` types.
4. Supports read-only preview compilation (`preview_scenario_edits`) producing serialized
   `.xml`, compiled `.vxml`, live static warnings, unified diffs, and round-trip checks
   without touching Oracle, DS, or disk.
"""
from __future__ import annotations

import difflib
import re
import xml.etree.ElementTree as ET
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

from app.services.vxml_compiler import (
    compare_vxml_golden,
    compile_scenario_to_vxml,
)
from app.services.xml_parser import (
    TABLEKIND_CATALOG,
    ParsedScenario,
    decode_wise_xml,
    encode_wise_xml,
    parse_input_vars,
    parse_scenario_xml,
    parse_select_voice,
)

# Nodes that live exclusively in `<tables>` + `<Link>` without a `<Components>` entry
TABLE_ONLY_TABLEKINDS: Set[int] = {4, 8, 9}

# Default `<COMMON>` child elements in canonical Deotis order
_DEFAULT_COMMON_FIELDS: List[Tuple[str, str]] = [
    ("itemkey", ""),
    ("itemkind", ""),
    ("itemname", ""),
    ("itemservicecode", ""),
    ("itemservicename", ""),
    ("itemtext", ""),
    ("itemLocationMemory", "0"),
    ("itemPreviousMemory", "0"),
    ("itemPushMemoryIdx", ""),
    ("itemAssignServiceCode", ""),
    ("itemAddUserVxml", ""),
    ("itemCTILink", "false"),
    ("itemDigitAtService", ""),
    ("itemReasonAtService", "0"),
    ("itemQueueNumToAgent", "0"),
    ("itemPopupInfoToAgent", ""),
    ("itemDN", ""),
    ("itemANI", ""),
]

# Canonical section blueprints for brand-new Deotis `<Components>` entries
_DEFAULT_SECTIONS_BY_TK: Dict[int, Tuple[str, List[Tuple[str, List[Tuple[str, str]]]]]] = {
    0: (
        "START4",
        [
            (
                "ERR",
                [
                    ("ErrMaxTime", "5"),
                    ("ErrMaxCount", "3"),
                    ("ErrInput", ""),
                    ("ErrInputCount", "0"),
                    ("ErrCountOver", ""),
                    ("ErrCountOverCount", "0"),
                    ("ErrTimeOver", ""),
                    ("ErrTimeOverCount", "0"),
                    ("ErrLastBargein", "0"),
                    ("ErrProcess", "0"),
                    ("ErrDigit", "*"),
                    ("ErrDigitVoice", ""),
                    ("ErrDigitVoiceCount", "0"),
                ],
            ),
        ],
    ),
    1: (
        "PLAYVOICE4",
        [
            (
                "PLAYVOICE",
                [
                    ("Async", "0"),
                    ("BargeinDTMF", "1"),
                    ("ClearDTMF", "0"),
                    ("BargeinSwitch", "0"),
                    ("SelectVoice", ""),
                    ("SelectVoiceCount", "0"),
                ],
            ),
        ],
    ),
    2: (
        "FLOWDTMF4",
        [
            (
                "PLAYVOICE",
                [
                    ("Async", "0"),
                    ("BargeinDTMF", "1"),
                    ("ClearDTMF", "0"),
                    ("BargeinSwitch", "0"),
                    ("SelectVoice", ""),
                    ("SelectVoiceCount", "0"),
                ],
            ),
            (
                "ERR",
                [
                    ("ErrMaxTime", "5"),
                    ("ErrMaxCount", "3"),
                    ("ErrInput", ""),
                    ("ErrInputCount", "0"),
                    ("ErrCountOver", ""),
                    ("ErrCountOverCount", "0"),
                    ("ErrTimeOver", ""),
                    ("ErrTimeOverCount", "0"),
                    ("ErrLastBargein", "0"),
                    ("ErrProcess", "0"),
                    ("ErrDigit", "*"),
                    ("ErrDigitVoice", ""),
                    ("ErrDigitVoiceCount", "0"),
                ],
            ),
            (
                "FLOWDTMF",
                [
                    ("VarName", ""),
                    ("BargeinDTMF", "1"),
                    ("BargeinSwitch", "0"),
                    ("PrevDTMF", "0"),
                    ("ClearDigitBuffer", "0"),
                ],
            ),
        ],
    ),
    3: (
        "INPUTDTMF4",
        [
            (
                "PLAYVOICE",
                [
                    ("Async", "0"),
                    ("BargeinDTMF", "1"),
                    ("ClearDTMF", "0"),
                    ("BargeinSwitch", "0"),
                    ("SelectVoice", ""),
                    ("SelectVoiceCount", "0"),
                ],
            ),
            (
                "ERR",
                [
                    ("ErrMaxTime", "5"),
                    ("ErrMaxCount", "3"),
                    ("ErrInput", ""),
                    ("ErrInputCount", "0"),
                    ("ErrCountOver", ""),
                    ("ErrCountOverCount", "0"),
                    ("ErrTimeOver", ""),
                    ("ErrTimeOverCount", "0"),
                    ("ErrLastBargein", "0"),
                    ("ErrProcess", "0"),
                    ("ErrDigit", "*"),
                    ("ErrDigitVoice", ""),
                    ("ErrDigitVoiceCount", "0"),
                ],
            ),
            (
                "INPUTDTMF",
                [
                    ("EndDigits", ""),
                    ("VarName", ""),
                    ("VarLength", ""),
                    ("BargeinDTMF", "1"),
                    ("Password", "0"),
                    ("EndCheck", "1"),
                    ("ClearDigitBuffer", "0"),
                ],
            ),
        ],
    ),
    5: (
        "CALLEND4",
        [
            (
                "PLAYVOICE",
                [
                    ("Async", "0"),
                    ("BargeinDTMF", "1"),
                    ("ClearDTMF", "0"),
                    ("BargeinSwitch", "0"),
                    ("SelectVoice", ""),
                    ("SelectVoiceCount", "0"),
                ],
            ),
            ("CALLEND", [("LineKind", "2"), ("ReSwitchCall", "0"), ("ScenarioEnd", "0")]),
        ],
    ),
    6: (
        "CALLTRANS4",
        [
            (
                "PLAYVOICE",
                [
                    ("Async", "0"),
                    ("BargeinDTMF", "1"),
                    ("ClearDTMF", "0"),
                    ("BargeinSwitch", "0"),
                    ("SelectVoice", ""),
                    ("SelectVoiceCount", "0"),
                ],
            ),
            (
                "CALLTANS",  # Intentional Deotis vendor typo preserved!
                [
                    ("DN", ""),
                    ("Acd", ""),
                    ("WaitSound", ""),
                    ("WaitVar", ""),
                    ("WaitCount", ""),
                    ("PopData", ""),
                    ("LinkKind", "2"),
                    ("C3Call", "0"),
                    ("UUIToken", "|"),
                    ("UUIType", "0"),
                    ("TransferMode", "1"),
                    ("TransferReason", ""),
                    ("TransferResult", ""),
                    ("CallTransAddVxml", ""),
                    ("PreAgentNum", ""),
                ],
            ),
        ],
    ),
    7: (
        "CALLBACK4",
        [
            (
                "PLAYVOICE",
                [
                    ("Async", "0"),
                    ("BargeinDTMF", "1"),
                    ("ClearDTMF", "0"),
                    ("BargeinSwitch", "0"),
                    ("SelectVoice", ""),
                    ("SelectVoiceCount", "0"),
                ],
            ),
            ("CALLBACK", []),
        ],
    ),
    10: ("LINKSCENARIO4", [("LINKSCENARIO", [("ScenarioFile", ""), ("ReEnter", "0")])]),
    11: ("FLOWCONDITION4", [("FLOWCONDITION", [("CallRoute", "0"), ("Condition", ""), ("ConditionCount", "0")])]),
    13: (
        "SERVERTCPIP4",
        [
            ("FLOWCONDITION", [("CallRoute", "0"), ("Condition", ""), ("ConditionCount", "0")]),
            (
                "SERVERTCPIP",
                [
                    ("SendPacket", ""),
                    ("RecvPacket", ""),
                    ("Connect", "1"),
                    ("Close", "1"),
                    ("TimeOut", "15"),
                    ("Continue", "0"),
                    ("Application", "0"),
                    ("CallProc", "0"),
                    ("InitRt", "0"),
                    ("UserInfo", "0"),
                    ("CTIType", "0"),
                    ("SendToken", "|"),
                    ("ReceiveToken", "|"),
                    ("UUIToken", "|"),
                    ("RecvLengthType", "1"),
                    ("RecvLength", "4"),
                    ("ESB", "0"),
                    ("ASYNCSTOP", "1"),
                    ("RecvSplitType", "0"),
                    ("RecvSplitString", "|"),
                    ("SendPacketType", "0"),
                    ("RecvPacketType", "0"),
                    ("UUIPacketType", "0"),
                    ("SendEncryption", "0"),
                    ("RecvEncryption", "0"),
                    ("Asynctype", "0"),
                    ("Asynctimeout", "15"),
                    ("SendLengthType", "0"),
                    ("SendLength", "0"),
                    ("SendSplitType", "0"),
                    ("SendSplitString", "|"),
                    ("SendArrayMode", "0"),
                    ("RecvArrayMode", "0"),
                ],
            ),
        ],
    ),
    14: (
        "LINKCOMPONENT4",
        [("LINKCOMPONENT", [("LinkComponentType", "0"), ("ScenarioFile", ""), ("ComponentIndex", "")])],
    ),
    15: (
        "INPUTVARIABLE4",
        [
            ("FLOWCONDITION", [("CallRoute", "0"), ("Condition", ""), ("ConditionCount", "0")]),
            ("INPUTVARIABLE", [("InputVarCount", "0"), ("InputVar", "")]),
        ],
    ),
    38: ("INPUTVXML4", [("INPUTVXML", [("UserMakeVxml", "")])]),
    40: ("INPUTDESCRIPTION4", [("INPUTDESCRIPTION", [("Description", "")])]),
    45: (
        "PLAYMOBILE4",
        [
            (
                "PLAYVOICE",
                [
                    ("Async", "0"),
                    ("BargeinDTMF", "1"),
                    ("ClearDTMF", "0"),
                    ("BargeinSwitch", "0"),
                    ("SelectVoice", ""),
                    ("SelectVoiceCount", "0"),
                ],
            ),
            ("PLAYMOBILE", [("SelectMobileTemplateFileName", ""), ("SelectMobileTemplateString", "")]),
        ],
    ),
    46: (
        "SERVERMOBILE4",
        [
            ("FLOWCONDITION", [("CallRoute", "0"), ("Condition", ""), ("ConditionCount", "0")]),
            (
                "SERVERMOBILE",
                [
                    ("Sound", ""),
                    ("RecvPacket", ""),
                    ("TimeOut", "60"),
                    ("ReceiveToken", "|"),
                    ("ESB", "0"),
                    ("ASYNCSTOP", "1"),
                    ("RecvSplitType", "0"),
                    ("RecvSplitString", "|"),
                    ("ESBPacketNumber", ""),
                    ("RecvPacketType", "0"),
                ],
            ),
        ],
    ),
}


# =====================================================================
# Field-level serializers (exact inverses of xml_parser.py)
# =====================================================================

def _fmt_num(val: float, existing: Optional[str] = None) -> str:
    if existing is not None:
        try:
            if abs(float(existing) - float(val)) < 1e-6:
                return existing
        except ValueError:
            pass
    fval = float(val)
    if fval.is_integer():
        return str(int(fval))
    return f"{fval:.4f}".rstrip("0").rstrip(".")


def _voice_signature(v: Dict[str, Any]) -> Tuple[Any, ...]:
    return (
        v.get("record_file_code"),
        (v.get("kind") or "File").strip(),
        (v.get("subkind") or "").strip(),
        v.get("file_path") or "",
        v.get("var_name") or "",
        v.get("front") or "",
        v.get("back") or "",
    )


def serialize_select_voice(voices: List[Dict[str, Any]]) -> Tuple[str, int]:
    """Serialize structured VoiceRef dicts back to Deotis `@code|seq|kind|subkind|...` format."""
    if not voices:
        return "", 0
    chunks: List[str] = []
    for idx, v in enumerate(voices, start=1):
        kind = (v.get("kind") or "File").strip()
        subkind = (v.get("subkind") or ("VOICE_FILE" if kind.lower() == "file" else "VARIABLE")).strip()
        sub_up = subkind.upper()
        seq = v.get("seq") or idx
        raw_entry = (v.get("raw_entry") or "").strip()

        # Preserve verbatim raw_entry if core fields still match it
        if raw_entry.startswith("@"):
            parsed_raw = parse_select_voice(raw_entry)
            if len(parsed_raw) == 1 and _voice_signature(parsed_raw[0].to_dict()) == _voice_signature(v):
                chunks.append(raw_entry)
                continue

        if sub_up == "TTS":
            code = v.get("record_file_code")
            code_s = str(code) if code is not None else ""
            text_val = v.get("file_path") or ""
            chunks.append(f"@{code_s}|{seq}|{kind}|TTS|{text_val}||10|TTS직접입력||")
        elif sub_up == "VOC_VAR":
            vname = (v.get("var_name") or (v.get("file_path") or "").split("-", 1)[0]).strip()
            chunks.append(f"@{vname}|{seq}|{kind}|VOC_VAR|{vname}--||11|TTS변수TTS조합||")
        elif sub_up == "VARIABLE" or kind.lower() != "file":
            vname = (v.get("var_name") or (v.get("file_path") or "").split("-", 1)[0]).strip()
            front = v.get("front") or ""
            back = v.get("back") or ""
            chunks.append(f"@{vname}|{seq}|{kind}|VARIABLE|{vname}-{front}-{back}||11|TTS변수TTS조합||")
        else:
            code = v.get("record_file_code")
            code_s = str(code) if code is not None else "0"
            fpath = (v.get("file_path") or "").strip()
            chunks.append(f"@{code_s}|{seq}|File|VOICE_FILE|{fpath}||9|음성파일||")

    return "".join(chunks), len(chunks)


def serialize_input_vars(variables: List[Dict[str, Any]]) -> Tuple[str, int]:
    """Serialize structured InputVar dicts back to Deotis `@seq|name|expr|flag1|flag2|desc` format."""
    if not variables:
        return "", 0
    chunks: List[str] = []
    for idx, v in enumerate(variables, start=1):
        seq = str(v.get("seq") or idx).strip()
        name = str(v.get("name") or "").strip()
        expr = str(v.get("expr") or "").strip()
        flag1 = str(v.get("flag1") if v.get("flag1") is not None else "0").strip()
        flag2 = str(v.get("flag2") if v.get("flag2") is not None else "0").strip()
        desc = str(v.get("desc") or ("값입력" if flag2 == "1" else "변수입력")).strip()
        chunks.append(f"@{seq}|{name}|{expr}|{flag1}|{flag2}|{desc}")
    return "".join(chunks), len(chunks)


def serialize_packet_ref(pkt: Optional[Dict[str, Any]]) -> str:
    """Serialize packet dict back to `@code|1|PACKET|name|id||13|전문정의`."""
    if not pkt:
        return ""
    code = str(pkt.get("packet_code") or "").strip()
    if not code:
        return ""
    raw = str(pkt.get("raw") or "").strip()
    if raw.startswith(f"@{code}|"):
        return raw
    name = str(pkt.get("name") or code).strip()
    pid = str(pkt.get("id") or code).strip()
    return f"@{code}|1|PACKET|{name}|{pid}||13|전문정의"


def build_condition_raw(edge: Dict[str, Any]) -> str:
    """Build 9-field Deotis `Condition` attribute string for `C` edges."""
    expr = (edge.get("condition_expr") or "").strip()
    raw = (edge.get("condition") or "").strip()
    if not expr:
        return ""
    # Preserve existing raw string if its 8th field already matches expr
    raw_parts = raw.split("|") if raw else []
    if len(raw_parts) >= 8 and raw_parts[7].strip() == expr:
        return raw
    label = (edge.get("text") or edge.get("label") or (raw_parts[0] if raw_parts else "") or expr).strip()
    # Best-effort decomposition for simple `var op 'val'` or numeric `var op num` expressions
    m = re.fullmatch(r"([a-zA-Z_][a-zA-Z0-9_]*)\s*(==|!=|>=|<=|>|<)\s*(?:'([^']*)'|(-?\d+(?:\.\d+)?))", expr)
    if m:
        var_name = m.group(1)
        op = m.group(2)
        val = m.group(3) if m.group(3) is not None else (m.group(4) or "")
        # Preserve legacy flags/columns (indices 2..4) when original structured condition existed
        p2 = raw_parts[2] if len(raw_parts) >= 8 else ""
        p3 = raw_parts[3] if len(raw_parts) >= 8 else "0"
        p4 = raw_parts[4] if len(raw_parts) >= 8 else "0"
        tail = "|".join(raw_parts[8:]) if len(raw_parts) > 8 else ""
        return f"{label}|{var_name}|{p2}|{p3}|{p4}|{op}|{val}|{expr}|{tail}"
    # Complex expression: preserve existing structured slots when present instead of zeroing them out
    if len(raw_parts) >= 8:
        patched = list(raw_parts)
        patched[0] = label
        patched[7] = expr
        return "|".join(patched)
    return f"{label}|||||||{expr}|"


def build_edge_tag(edge: Dict[str, Any], link_idx: int, force_idx: bool = False) -> str:
    """Build or preserve Deotis `<Link Tag="...">` string."""
    tag_type = (edge.get("tag_type") or "N").strip().upper()
    tag_value = (edge.get("tag_value") or "").strip()
    orig_tag = (edge.get("tag") or "").strip()

    if orig_tag and not force_idx:
        parts = orig_tag.split("|")
        ot = parts[0].strip().upper() if len(parts) > 0 else ""
        ov = parts[2].strip() if len(parts) > 2 else ""
        if ot == tag_type and ov == tag_value:
            return orig_tag

    idx_str = str(link_idx) if force_idx else str(edge.get("tag_index") or link_idx).strip()
    if not idx_str.isdigit():
        idx_str = str(link_idx)
    if tag_type == "N":
        return f"N|{idx_str}|"
    if tag_type == "D":
        return f"D|{idx_str}|{tag_value}|"
    if tag_type in ("S", "A", "T", "C"):
        return f"{tag_type}|{idx_str}|{tag_value}"
    return orig_tag or f"N|{idx_str}|"


def _default_edge_text(tag_type: str, tag_value: str, condition_expr: str) -> str:
    if tag_type == "N":
        return "다음"
    if tag_type == "D":
        return f"DTMF : {tag_value}" if tag_value else "이외"
    if tag_type == "S":
        return f"DNIS : {tag_value}" if tag_value else "이외"
    if tag_type == "A":
        return f"Day : {tag_value}" if tag_value else "Day : 이외"
    if tag_type == "T":
        if len(tag_value) == 8 and tag_value.isdigit():
            return f"Time : {tag_value[:2]}-{tag_value[4:6]}"
        return f"Time : {tag_value}" if tag_value else "Time : 이외"
    if tag_type == "C":
        return condition_expr if condition_expr else "조건외(else)"
    return ""


def next_available_node_key(nodes: List[Dict[str, Any]]) -> str:
    max_id = 0
    for n in nodes:
        k = str(n.get("key") or "").strip()
        if k.isdigit():
            max_id = max(max_id, int(k))
    return str(max_id + 1)


def create_blank_scenario_xml(scenario_flow: str = "0") -> bytes:
    """Create a minimal authentic Deotis WISEPORTAL `.xml` containing START4."""
    xml_text = (
        f'<?xml version="1.0" encoding="euc-kr"?>\n'
        f'<Scenario ScenarioFlow="{scenario_flow}">\n'
        f'  <tables>\n'
        f'    <table key="1" tabletext="[1]시작" tablekind="0" text="" intx="80" inty="120" cx="106.2656" cy="51" tag="T" memo="" prev="false" selected="false" />\n'
        f'  </tables>\n'
        f'  <Components>\n'
        f'    <START4 id="1">\n'
        f'      <COMMON>\n'
        f'        <itemkey value="1" />\n'
        f'        <itemkind value="0" />\n'
        f'        <itemname value="[1]시작" />\n'
        f'        <itemservicecode value="" />\n'
        f'        <itemservicename value="" />\n'
        f'        <itemtext value="" />\n'
        f'        <itemLocationMemory value="0" />\n'
        f'        <itemPreviousMemory value="0" />\n'
        f'        <itemPushMemoryIdx value="" />\n'
        f'        <itemAssignServiceCode value="" />\n'
        f'        <itemAddUserVxml value="" />\n'
        f'        <itemCTILink value="false" />\n'
        f'        <itemDigitAtService value="" />\n'
        f'        <itemReasonAtService value="0" />\n'
        f'        <itemQueueNumToAgent value="0" />\n'
        f'        <itemPopupInfoToAgent value="" />\n'
        f'        <itemDN value="" />\n'
        f'        <itemANI value="" />\n'
        f'      </COMMON>\n'
        f'      <ERR>\n'
        f'        <ErrMaxTime value="5" />\n'
        f'        <ErrMaxCount value="3" />\n'
        f'        <ErrInput value="" />\n'
        f'        <ErrInputCount value="0" />\n'
        f'        <ErrCountOver value="" />\n'
        f'        <ErrCountOverCount value="0" />\n'
        f'        <ErrTimeOver value="" />\n'
        f'        <ErrTimeOverCount value="0" />\n'
        f'        <ErrLastBargein value="0" />\n'
        f'        <ErrProcess value="0" />\n'
        f'        <ErrDigit value="*" />\n'
        f'        <ErrDigitVoice value="" />\n'
        f'        <ErrDigitVoiceCount value="0" />\n'
        f'      </ERR>\n'
        f'    </START4>\n'
        f'  </Components>\n'
        f'</Scenario>\n'
    )
    return encode_wise_xml(xml_text, "euc-kr")


# =====================================================================
# DOM helpers
# =====================================================================

def _ensure_child(parent: ET.Element, tag: str) -> ET.Element:
    el = parent.find(tag)
    if el is None:
        el = ET.SubElement(parent, tag)
    return el


def _set_kv(section: ET.Element, key: str, value: str) -> None:
    ch = section.find(key)
    if ch is None:
        ch = ET.SubElement(section, key)
    ch.attrib["value"] = value


def _get_kv(section: Optional[ET.Element], key: str, default: str = "") -> str:
    if section is None:
        return default
    ch = section.find(key)
    if ch is None:
        return default
    val = ch.attrib.get("value")
    if val is None:
        val = (ch.text or "").strip()
    return val


def _create_component_element(node_dict: Dict[str, Any]) -> Optional[ET.Element]:
    """Create a fresh Deotis `<Components>/<TAG id="...">` element for a newly added node."""
    tk = int(node_dict.get("tablekind", -1))
    if tk in TABLE_ONLY_TABLEKINDS:
        return None
    key = str(node_dict["key"]).strip()
    meta = TABLEKIND_CATALOG.get(tk, {"label": f"타입({tk})", "tag": f"NODE_{tk}"})
    bp = _DEFAULT_SECTIONS_BY_TK.get(tk)
    comp_tag = bp[0] if bp else (node_dict.get("component_tag") or meta.get("tag") or f"NODE_{tk}")

    comp_el = ET.Element(comp_tag, {"id": key})
    common_el = ET.SubElement(comp_el, "COMMON")
    ttext = (node_dict.get("tabletext") or f"[{key}]{meta['label']}").strip()
    memo = (node_dict.get("memo") or "").strip()
    for ck, cdef in _DEFAULT_COMMON_FIELDS:
        val = cdef
        if ck == "itemkey":
            val = key
        elif ck == "itemkind":
            val = str(tk)
        elif ck == "itemname":
            val = ttext
        elif ck == "itemtext":
            val = memo
        ET.SubElement(common_el, ck, {"value": val})

    if bp:
        for sec_tag, fields in bp[1]:
            sec_el = ET.SubElement(comp_el, sec_tag)
            for fk, fdef in fields:
                ET.SubElement(sec_el, fk, {"value": fdef})
    return comp_el


def _sync_voice_field(
    section: ET.Element,
    field_name: str,
    count_field: Optional[str],
    voices_for_field: List[Dict[str, Any]],
) -> None:
    """Update a Deotis voice list attribute (`SelectVoice`, `ErrInput`, ...) only if changed."""
    existing_raw = _get_kv(section, field_name, "")
    existing_parsed = parse_select_voice(existing_raw, field_name)
    existing_sigs = [_voice_signature(v.to_dict()) for v in existing_parsed]
    new_sigs = [_voice_signature(v) for v in voices_for_field]
    if existing_sigs == new_sigs:
        return
    serialized, cnt = serialize_select_voice(voices_for_field)
    _set_kv(section, field_name, serialized)
    if count_field:
        _set_kv(section, count_field, str(cnt))


def _update_component_in_place(
    comp_el: ET.Element,
    node_dict: Dict[str, Any],
    orig_parsed_memo: Optional[str],
    is_new: bool,
) -> ET.Element:
    """Apply structured node edits to an existing or newly created `<Components>` element."""
    raw_override = (node_dict.get("raw_xml_override") or "").strip()
    if raw_override:
        try:
            replacement = ET.fromstring(raw_override)
        except ET.ParseError as exc:
            raise ValueError(f"노드 [{node_dict.get('key')}] Raw XML 문법 오류: {exc}")
        return replacement

    key = str(node_dict["key"]).strip()
    tk = int(node_dict.get("tablekind", -1))

    # 1. COMMON section
    common_el = _ensure_child(comp_el, "COMMON")
    incoming_common: Dict[str, Any] = node_dict.get("common") or {}
    for ck, cv in incoming_common.items():
        if cv is None:
            continue
        sval = str(cv)
        if is_new or _get_kv(common_el, ck) != sval:
            _set_kv(common_el, ck, sval)

    # Always keep itemkey & itemkind aligned
    if _get_kv(common_el, "itemkey") != key:
        _set_kv(common_el, "itemkey", key)
    if _get_kv(common_el, "itemkind") != str(tk):
        _set_kv(common_el, "itemkind", str(tk))

    ttext = (node_dict.get("tabletext") or "").strip()
    if ttext and (is_new or ("itemname" not in incoming_common and _get_kv(common_el, "itemname") != ttext)):
        _set_kv(common_el, "itemname", ttext)

    # Sync memo -> COMMON/itemtext ONLY when explicitly changed by user
    new_memo = (node_dict.get("memo") or "").strip()
    if is_new or (orig_parsed_memo is not None and new_memo != orig_parsed_memo):
        if "itemtext" not in incoming_common or incoming_common.get("itemtext") == orig_parsed_memo:
            _set_kv(common_el, "itemtext", new_memo)

    # 2. Explicit properties section updates (skipping fields owned by structured payloads when provided)
    incoming_props: Dict[str, Dict[str, Any]] = node_dict.get("properties") or {}
    for sec_tag, kv_map in incoming_props.items():
        if not isinstance(kv_map, dict) or sec_tag == "COMMON":
            continue
        sec_el = _ensure_child(comp_el, sec_tag)
        for fk, fv in kv_map.items():
            if fv is None:
                continue
            sval = str(fv)
            if is_new or _get_kv(sec_el, fk) != sval:
                _set_kv(sec_el, fk, sval)

    # 3. Structured voices (SelectVoice, ErrInput, ErrTimeOver, ErrCountOver, ErrDigitVoice, WaitSound)
    if "voices" in node_dict and node_dict["voices"] is not None:
        voices_by_field: Dict[str, List[Dict[str, Any]]] = {}
        for v in node_dict["voices"]:
            sf = (v.get("source_field") or "SelectVoice").strip()
            voices_by_field.setdefault(sf, []).append(v)

        if comp_el.find("PLAYVOICE") is not None or "SelectVoice" in voices_by_field:
            pv_el = _ensure_child(comp_el, "PLAYVOICE")
            _sync_voice_field(pv_el, "SelectVoice", "SelectVoiceCount", voices_by_field.get("SelectVoice", []))

        err_el = comp_el.find("ERR")
        if err_el is not None or any(k in voices_by_field for k in ("ErrInput", "ErrTimeOver", "ErrCountOver", "ErrDigitVoice")):
            err_el = _ensure_child(comp_el, "ERR")
            for ef, cf in (
                ("ErrInput", "ErrInputCount"),
                ("ErrTimeOver", "ErrTimeOverCount"),
                ("ErrCountOver", "ErrCountOverCount"),
                ("ErrDigitVoice", "ErrDigitVoiceCount"),
            ):
                _sync_voice_field(err_el, ef, cf, voices_by_field.get(ef, []))

        ct_el = comp_el.find("CALLTANS")
        if ct_el is None and tk == 6 and "WaitSound" in voices_by_field:
            ct_el = _ensure_child(comp_el, "CALLTANS")
        if ct_el is not None and ("WaitSound" in voices_by_field or _get_kv(ct_el, "WaitSound")):
            ws_count_key = "WaitSoundCount" if ct_el.find("WaitSoundCount") is not None else None
            _sync_voice_field(ct_el, "WaitSound", ws_count_key, voices_by_field.get("WaitSound", []))

    # 4. Structured variables (INPUTVARIABLE4)
    if tk == 15 and "variables" in node_dict and node_dict["variables"] is not None:
        iv_el = _ensure_child(comp_el, "INPUTVARIABLE")
        existing_iv = parse_input_vars(_get_kv(iv_el, "InputVar", ""))
        new_vars = node_dict["variables"]
        def _var_sig(item: Dict[str, Any]) -> Tuple[str, ...]:
            return (
                str(item.get("name") or "").strip(),
                str(item.get("expr") or "").strip(),
                str(item.get("flag1") if item.get("flag1") is not None else "0").strip(),
                str(item.get("flag2") if item.get("flag2") is not None else "0").strip(),
                str(item.get("desc") or "").strip(),
            )
        if [_var_sig(x) for x in existing_iv] != [_var_sig(x) for x in new_vars]:
            iv_raw, iv_cnt = serialize_input_vars(new_vars)
            _set_kv(iv_el, "InputVar", iv_raw)
            _set_kv(iv_el, "InputVarCount", str(iv_cnt))

    # 5. Structured transfer_info (CALLTRANS4 / <CALLTANS>)
    if tk == 6 and node_dict.get("transfer_info"):
        ti = node_dict["transfer_info"]
        ct_el = comp_el.find("CALLTANS")
        if ct_el is None:
            ct_el = _ensure_child(comp_el, "CALLTANS")
        mapping = {
            "dn": "DN",
            "acd": "Acd",
            "pop_data": "PopData",
            "uui_token": "UUIToken",
            "uui_type": "UUIType",
            "transfer_mode": "TransferMode",
            "transfer_reason": "TransferReason",
            "transfer_result": "TransferResult",
        }
        for k_src, k_xml in mapping.items():
            if k_src in ti and ti[k_src] is not None:
                sval = str(ti[k_src])
                if is_new or _get_kv(ct_el, k_xml) != sval:
                    _set_kv(ct_el, k_xml, sval)

    # 6. Structured link_scenario (LINKSCENARIO4)
    if tk == 10 and node_dict.get("link_scenario") is not None:
        ls_el = _ensure_child(comp_el, "LINKSCENARIO")
        sval = str(node_dict["link_scenario"]).strip()
        if is_new or _get_kv(ls_el, "ScenarioFile") != sval:
            _set_kv(ls_el, "ScenarioFile", sval)

    # 7. Structured link_component (LINKCOMPONENT4)
    if tk == 14 and node_dict.get("link_component"):
        lc = node_dict["link_component"]
        lc_el = _ensure_child(comp_el, "LINKCOMPONENT")
        for src_k, xml_k in (("type", "LinkComponentType"), ("scenario_file", "ScenarioFile"), ("component_index", "ComponentIndex")):
            if src_k in lc and lc[src_k] is not None:
                _set_kv(lc_el, xml_k, str(lc[src_k]).strip())

    # 8. Structured server_comm (SERVERTCPIP4)
    if tk == 13 and node_dict.get("server_comm"):
        sc = node_dict["server_comm"]
        sc_el = _ensure_child(comp_el, "SERVERTCPIP")
        if "send_packet" in sc:
            sp = serialize_packet_ref(sc.get("send_packet"))
            if is_new or _get_kv(sc_el, "SendPacket") != sp:
                _set_kv(sc_el, "SendPacket", sp)
        if "recv_packet" in sc:
            rp = serialize_packet_ref(sc.get("recv_packet"))
            if is_new or _get_kv(sc_el, "RecvPacket") != rp:
                _set_kv(sc_el, "RecvPacket", rp)
        sc_map = {
            "timeout": "TimeOut",
            "connect": "Connect",
            "close": "Close",
            "send_token": "SendToken",
            "recv_token": "ReceiveToken",
            "recv_length_type": "RecvLengthType",
            "recv_length": "RecvLength",
            "async_stop": "ASYNCSTOP",
            "async_timeout": "Asynctimeout",
        }
        for src_k, xml_k in sc_map.items():
            if src_k in sc and sc[src_k] is not None:
                sval = str(sc[src_k])
                if is_new or _get_kv(sc_el, xml_k) != sval:
                    _set_kv(sc_el, xml_k, sval)

    # 9. Structured mobile_play (PLAYMOBILE4)
    if tk == 45 and node_dict.get("mobile_play"):
        mp = node_dict["mobile_play"]
        pm_el = _ensure_child(comp_el, "PLAYMOBILE")
        if "template_file" in mp and mp["template_file"] is not None:
            _set_kv(pm_el, "SelectMobileTemplateFileName", str(mp["template_file"]).strip())
        if "template_string" in mp and mp["template_string"] is not None:
            _set_kv(pm_el, "SelectMobileTemplateString", str(mp["template_string"]))

    # 10. Structured mobile_server (SERVERMOBILE4)
    if tk == 46 and node_dict.get("mobile_server"):
        ms = node_dict["mobile_server"]
        sm_el = _ensure_child(comp_el, "SERVERMOBILE")
        if "recv_packet" in ms:
            rp = serialize_packet_ref(ms.get("recv_packet"))
            if is_new or _get_kv(sm_el, "RecvPacket") != rp:
                _set_kv(sm_el, "RecvPacket", rp)
        for src_k, xml_k in (("timeout", "TimeOut"), ("recv_token", "ReceiveToken"), ("async_stop", "ASYNCSTOP")):
            if src_k in ms and ms[src_k] is not None:
                _set_kv(sm_el, xml_k, str(ms[src_k]))

    # 11. Structured user_vxml (INPUTVXML4)
    if tk == 38 and node_dict.get("user_vxml") is not None:
        uv_el = _ensure_child(comp_el, "INPUTVXML")
        sval = str(node_dict["user_vxml"])
        if is_new or _get_kv(uv_el, "UserMakeVxml") != sval:
            _set_kv(uv_el, "UserMakeVxml", sval)

    # 12. Memo description (INPUTDESCRIPTION4)
    if tk == 40:
        desc_el = _ensure_child(comp_el, "INPUTDESCRIPTION")
        if is_new or (orig_parsed_memo is not None and new_memo != orig_parsed_memo):
            _set_kv(desc_el, "Description", new_memo)

    return comp_el


# =====================================================================
# Main lossless XML serializer
# =====================================================================

def apply_graph_edits_to_xml(
    original_xml_bytes: bytes,
    edited_graph: Dict[str, Any],
) -> Tuple[bytes, str]:
    """Patch original Deotis `.xml` DOM losslessly with edited graph nodes/edges.

    Returns `(encoded_bytes, unicode_xml_text)`.
    """
    orig_text, orig_encoding = decode_wise_xml(original_xml_bytes)
    clean_text = orig_text.lstrip("\ufeff").strip()
    root = ET.fromstring(clean_text)

    # Baseline parsed snapshot for exact diffing (preserves untouched placeholder memos etc.)
    baseline = parse_scenario_xml(original_xml_bytes)
    baseline_nodes = baseline.node_map

    if edited_graph.get("scenario_flow") is not None:
        root.attrib["ScenarioFlow"] = str(edited_graph["scenario_flow"])

    incoming_nodes: List[Dict[str, Any]] = edited_graph.get("nodes") or []
    incoming_edges: List[Dict[str, Any]] = edited_graph.get("edges") or []

    # Validate invariants
    seen_keys: Set[str] = set()
    has_start = False
    tk_by_key: Dict[str, int] = {}
    for n in incoming_nodes:
        k = str(n.get("key") or "").strip()
        if not k:
            raise ValueError("노드 key는 비어 있을 수 없습니다.")
        if k in seen_keys:
            raise ValueError(f"중복된 노드 key: {k}")
        seen_keys.add(k)
        tk = int(n.get("tablekind", -1))
        tk_by_key[k] = tk
        if tk == 0:
            has_start = True
    if not has_start:
        raise ValueError("시작 노드(START4, tablekind=0)는 삭제할 수 없습니다.")

    # ------------------------------------------------------------------
    # 1. Patch <tables> in place
    # ------------------------------------------------------------------
    tables_root = root.find("tables")
    if tables_root is None:
        tables_root = ET.Element("tables")
        root.insert(0, tables_root)

    orig_tables: Dict[str, ET.Element] = {}
    for tbl in list(tables_root.findall("table")):
        k = str(tbl.attrib.get("key", "")).strip()
        if k:
            orig_tables[k] = tbl
        tables_root.remove(tbl)

    for n in incoming_nodes:
        k = str(n["key"]).strip()
        tk = int(n.get("tablekind", -1))
        meta = TABLEKIND_CATALOG.get(tk, {"label": f"타입({tk})"})
        orig_tbl = orig_tables.get(k)
        base_node = baseline_nodes.get(k)

        if orig_tbl is not None:
            tbl = orig_tbl
            tbl.attrib["key"] = k
            tbl.attrib["tablekind"] = str(tk)
            if n.get("tabletext") is not None:
                tbl.attrib["tabletext"] = str(n["tabletext"])
            # Update memo only if actually modified from baseline parsed memo
            new_memo = (n.get("memo") or "").strip()
            if base_node is None or new_memo != base_node.memo:
                tbl.attrib["memo"] = new_memo
            if n.get("x") is not None:
                tbl.attrib["intx"] = _fmt_num(n["x"], tbl.attrib.get("intx"))
            if n.get("y") is not None:
                tbl.attrib["inty"] = _fmt_num(n["y"], tbl.attrib.get("inty"))
            if n.get("width") is not None:
                tbl.attrib["cx"] = _fmt_num(n["width"], tbl.attrib.get("cx"))
            if n.get("height") is not None:
                tbl.attrib["cy"] = _fmt_num(n["height"], tbl.attrib.get("cy"))
        else:
            ttext = (n.get("tabletext") or f"[{k}]{meta['label']}").strip()
            tbl = ET.Element(
                "table",
                {
                    "key": k,
                    "tabletext": ttext,
                    "tablekind": str(tk),
                    "text": "",
                    "intx": _fmt_num(n.get("x", 100.0)),
                    "inty": _fmt_num(n.get("y", 100.0)),
                    "cx": _fmt_num(n.get("width", 106.2656)),
                    "cy": _fmt_num(n.get("height", 51.0)),
                    "tag": "T",
                    "memo": (n.get("memo") or "").strip() or "간단메모(60자)",
                    "prev": "false",
                    "selected": "false",
                },
            )
        tables_root.append(tbl)

    # ------------------------------------------------------------------
    # 2. Patch <Components> in place (matching exact (key, tablekind))
    # ------------------------------------------------------------------
    comp_root = root.find("Components")
    if comp_root is None:
        comp_root = ET.SubElement(root, "Components")

    orig_comp_list = list(comp_root)
    comp_by_key_kind: Dict[Tuple[str, int], int] = {}
    comp_by_key: Dict[str, int] = {}
    for idx, c in enumerate(orig_comp_list):
        ck = c.attrib.get("id", "")
        ikind = -1
        cm = c.find("COMMON")
        if cm is not None:
            ik_el = cm.find("itemkey")
            if ik_el is not None and ik_el.attrib.get("value"):
                ck = ik_el.attrib["value"]
            kd_el = cm.find("itemkind")
            if kd_el is not None and (kd_el.attrib.get("value") or "").lstrip("-").isdigit():
                ikind = int(kd_el.attrib["value"])
        if ck:
            if ikind >= 0:
                comp_by_key_kind[(str(ck), ikind)] = idx
            comp_by_key.setdefault(str(ck), idx)

    # Track indices of components owned by deleted baseline nodes so we remove them cleanly
    deleted_indices: Set[int] = set()
    for bk, bn in baseline_nodes.items():
        if bk not in seen_keys:
            di = comp_by_key_kind.get((bk, bn.tablekind))
            if di is None:
                di = comp_by_key.get(bk)
            if di is not None:
                deleted_indices.add(di)

    updated_by_index: Dict[int, ET.Element] = {}
    new_components: List[ET.Element] = []

    for n in incoming_nodes:
        k = str(n["key"]).strip()
        tk = int(n.get("tablekind", -1))
        base_node = baseline_nodes.get(k)
        orig_memo = base_node.memo if base_node is not None else None

        # If an existing key changed its tablekind, remove its old mismatched <Components> element
        if base_node is not None and base_node.tablekind != tk:
            old_idx = comp_by_key_kind.get((k, base_node.tablekind))
            if old_idx is None:
                old_idx = comp_by_key.get(k)
            if old_idx is not None:
                deleted_indices.add(old_idx)

        if tk in TABLE_ONLY_TABLEKINDS:
            continue

        cidx = comp_by_key_kind.get((k, tk))
        if cidx is None and base_node is not None and base_node.tablekind == tk:
            cidx = comp_by_key.get(k)

        if cidx is not None and cidx not in deleted_indices:
            el = orig_comp_list[cidx]
            updated = _update_component_in_place(el, n, orig_parsed_memo=orig_memo, is_new=False)
            updated_by_index[cidx] = updated
        else:
            fresh = _create_component_element(n)
            if fresh is not None:
                updated = _update_component_in_place(fresh, n, orig_parsed_memo=None, is_new=True)
                new_components.append(updated)

    # Optional top-level start_err_defaults override onto START4:
    # Only fill keys NOT already carried on START4's own properties.ERR / error voices so
    # explicit edits made on START4 in NodeInspector are never reverted by a stale top-level map.
    start_err_override = edited_graph.get("start_err_defaults")
    if isinstance(start_err_override, dict) and start_err_override:
        start_node = next((n for n in incoming_nodes if int(n.get("tablekind", -1)) == 0), None)
        start_key = str(start_node["key"]).strip() if start_node else None
        if start_key and start_node is not None:
            sidx = comp_by_key_kind.get((start_key, 0))
            if sidx is not None and sidx in updated_by_index:
                node_err_props = (start_node.get("properties") or {}).get("ERR") or {}
                has_node_voices_field = "voices" in start_node and isinstance(start_node.get("voices"), list)
                err_voice_fields = {"ErrInput", "ErrTimeOver", "ErrCountOver"}
                err_el = _ensure_child(updated_by_index[sidx], "ERR")
                for ek, ev in start_err_override.items():
                    if ek in node_err_props:
                        continue
                    if has_node_voices_field and ek in err_voice_fields:
                        continue
                    if ev is not None and _get_kv(err_el, ek) != str(ev):
                        _set_kv(err_el, ek, str(ev))

    # Rebuild <Components> preserving exact order of untouched/updated items + appending new items
    for c in orig_comp_list:
        comp_root.remove(c)
    for idx, c in enumerate(orig_comp_list):
        if idx in deleted_indices:
            continue
        comp_root.append(updated_by_index.get(idx, c))
    for nc in new_components:
        comp_root.append(nc)

    # ------------------------------------------------------------------
    # 3. Rebuild <Link> elements in-place between <tables> and <Components>
    # ------------------------------------------------------------------
    # Determine insertion anchor (where the first <Link> lived, or right after <tables>)
    root_children = list(root)
    first_link_pos: Optional[int] = None
    orig_links: List[ET.Element] = []
    for i, ch in enumerate(root_children):
        if ch.tag == "Link":
            if first_link_pos is None:
                first_link_pos = i
            orig_links.append(ch)
            root.remove(ch)

    if first_link_pos is None:
        cur_children = list(root)
        try:
            first_link_pos = cur_children.index(tables_root) + 1
        except ValueError:
            first_link_pos = len(cur_children)

    # Pool original links for lossless attribute & <Point> reuse
    link_pool_exact: Dict[Tuple[str, str, str], List[ET.Element]] = {}
    link_pool_loose: Dict[Tuple[str, str, str, str], List[ET.Element]] = {}
    used_links: Set[int] = set()

    for idx, lk in enumerate(orig_links):
        src = lk.attrib.get("Org", "").split("|")[-1].strip()
        dst = lk.attrib.get("Dst", "").split("|")[-1].strip()
        tag = lk.attrib.get("Tag", "")
        tp = tag.split("|")
        tt = tp[0].strip() if len(tp) > 0 else ""
        tv = tp[2].strip() if len(tp) > 2 else ""
        link_pool_exact.setdefault((src, dst, tag), []).append((idx, lk))
        link_pool_loose.setdefault((src, dst, tt, tv), []).append((idx, lk))

    def _pop_matching_link(src: str, dst: str, tag: str, tt: str, tv: str) -> Optional[ET.Element]:
        for pool, pkey in ((link_pool_exact, (src, dst, tag)), (link_pool_loose, (src, dst, tt, tv))):
            bucket = pool.get(pkey, [])
            while bucket:
                idx, el = bucket.pop(0)
                if idx not in used_links:
                    used_links.add(idx)
                    return el
        return None

    # Find highest numeric link index to allocate clean fresh tag indices without collisions
    max_link_idx = 0
    baseline_link_indices: Set[int] = set()
    for lk in orig_links:
        tp = lk.attrib.get("Tag", "").split("|")
        if len(tp) > 1 and tp[1].strip().isdigit():
            v_idx = int(tp[1].strip())
            baseline_link_indices.add(v_idx)
            max_link_idx = max(max_link_idx, v_idx)

    emitted_link_indices: Set[int] = set()
    rebuilt_links: List[ET.Element] = []
    cond_edges_by_src: Dict[str, List[Tuple[str, str]]] = {}

    def _extract_tag_idx(tag_str: str) -> Optional[int]:
        tp = (tag_str or "").split("|")
        if len(tp) > 1 and tp[1].strip().isdigit():
            return int(tp[1].strip())
        return None

    for e in incoming_edges:
        src = str(e.get("source") or "").strip()
        dst = str(e.get("target") or "").strip()
        if not src or not dst:
            continue
        tag_type = (e.get("tag_type") or "N").strip().upper()
        tag_value = (e.get("tag_value") or "").strip()
        orig_tag_str = (e.get("tag") or "").strip()

        matched_el = _pop_matching_link(src, dst, orig_tag_str, tag_type, tag_value)
        if matched_el is not None:
            lk_el = matched_el
            final_tag = build_edge_tag(e, max_link_idx + 1)
            if final_tag != orig_tag_str and not orig_tag_str:
                max_link_idx += 1
            t_idx = _extract_tag_idx(final_tag)
            if t_idx is not None:
                emitted_link_indices.add(t_idx)
                max_link_idx = max(max_link_idx, t_idx)
            lk_el.attrib["Org"] = f"F|{src}"
            lk_el.attrib["Dst"] = f"H|{dst}"
            if src in tk_by_key:
                lk_el.attrib["OrgKind"] = str(tk_by_key[src])
            if dst in tk_by_key:
                lk_el.attrib["DstKind"] = str(tk_by_key[dst])
            lk_el.attrib["Tag"] = final_tag
            if e.get("text") is not None:
                lk_el.attrib["Text"] = str(e["text"])
            if tag_type == "C":
                cond_raw = build_condition_raw(e)
                lk_el.attrib["Condition"] = cond_raw
            elif lk_el.attrib.get("Condition"):
                lk_el.attrib["Condition"] = ""
            lk_el.attrib["Enabled"] = "true" if e.get("enabled", True) else "false"
        else:
            # Ensure newly added/pasted edges never reuse an existing <Link Tag> index
            cand_idx = _extract_tag_idx(orig_tag_str)
            if cand_idx is None:
                raw_ti = str(e.get("tag_index") or "").strip()
                cand_idx = int(raw_ti) if raw_ti.isdigit() else None
            if cand_idx is None or cand_idx in emitted_link_indices or cand_idx in baseline_link_indices:
                max_link_idx += 1
                final_tag = build_edge_tag(e, max_link_idx, force_idx=True)
                emitted_link_indices.add(max_link_idx)
            else:
                final_tag = build_edge_tag(e, cand_idx)
                emitted_link_indices.add(cand_idx)
                max_link_idx = max(max_link_idx, cand_idx)
            cond_raw = build_condition_raw(e) if tag_type == "C" else ""
            text_val = (e.get("text") or "").strip() or _default_edge_text(
                tag_type, tag_value, (e.get("condition_expr") or "").strip()
            )
            lk_el = ET.Element(
                "Link",
                {
                    "Org": f"F|{src}",
                    "OrgKind": str(tk_by_key.get(src, e.get("org_kind", -1))),
                    "Dst": f"H|{dst}",
                    "DstKind": str(tk_by_key.get(dst, e.get("dst_kind", -1))),
                    "Text": text_val,
                    "Tag": final_tag,
                    "Tooltip": text_val,
                    "Condition": cond_raw,
                    "Enabled": "true" if e.get("enabled", True) else "false",
                    "selected": "false",
                },
            )
            for pt in e.get("points") or []:
                if "x" in pt and "y" in pt:
                    ET.SubElement(lk_el, "Point", {"X": _fmt_num(pt["x"]), "Y": _fmt_num(pt["y"])})

        rebuilt_links.append(lk_el)
        if tag_type == "C" and lk_el.attrib.get("Condition"):
            tp = lk_el.attrib["Tag"].split("|")
            l_idx = tp[1].strip() if len(tp) > 1 else ""
            cond_edges_by_src.setdefault(src, []).append((lk_el.attrib["Condition"], l_idx))

    for offset, lk_el in enumerate(rebuilt_links):
        root.insert(first_link_pos + offset, lk_el)

    # ------------------------------------------------------------------
    # 4. Keep <FLOWCONDITION> metadata synced whenever C edges changed (expr, label, or link index)
    # ------------------------------------------------------------------
    orig_cond_sig_by_src: Dict[str, List[Tuple[str, str]]] = {}
    for be in baseline.edges:
        if be.tag_type == "C" and (be.condition or be.condition_expr):
            orig_cond_sig_by_src.setdefault(be.source, []).append((be.condition or "", be.tag_index or ""))

    for c in comp_root:
        cm = c.find("COMMON")
        ck = _get_kv(cm, "itemkey", c.attrib.get("id", ""))
        fc = c.find("FLOWCONDITION")
        if fc is None or not ck:
            continue
        items = cond_edges_by_src.get(ck, [])
        if orig_cond_sig_by_src.get(ck, []) != items:
            cond_str = "".join(f"@{cond_raw}|{l_idx}" for cond_raw, l_idx in items)
            _set_kv(fc, "Condition", cond_str)
            _set_kv(fc, "ConditionCount", str(len(items)))

    # ------------------------------------------------------------------
    # 5. Format & encode back to Deotis XML (`euc-kr` / `utf-8`)
    # ------------------------------------------------------------------
    ET.indent(root, space="  ")
    body_xml = ET.tostring(root, encoding="unicode", short_empty_elements=True)
    enc_decl = "euc-kr" if orig_encoding.lower() in ("euc-kr", "cp949", "euckr") else "utf-8"
    full_xml_text = f'<?xml version="1.0" encoding="{enc_decl}"?>\n{body_xml}\n'
    encoded_bytes = encode_wise_xml(full_xml_text, enc_decl)
    return encoded_bytes, full_xml_text


# =====================================================================
# Read-only edit preview & verification helper (Stage 1 / Stage 2 bridge)
# =====================================================================

def preview_scenario_edits(
    site_code: int,
    scenario_code: int,
    original_xml_bytes: bytes,
    edited_graph: Dict[str, Any],
    original_vxml_bytes: Optional[bytes] = None,
    uui_resolver: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
    packet_resolver: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
    known_vars: Optional[Set[str]] = None,
    voice_script_map: Optional[Dict[int, str]] = None,
    voice_path_map: Optional[Dict[str, Dict[str, Any]]] = None,
    oracle_connected: bool = False,
) -> Dict[str, Any]:
    """Pure in-memory preview: serialize edited graph -> re-parse -> compile VXML -> diff.

    Performs ZERO disk, Oracle, or DS mutations.
    """
    orig_xml_text, _ = decode_wise_xml(original_xml_bytes)
    orig_parsed = parse_scenario_xml(
        original_xml_bytes,
        site_code=site_code,
        scenario_code=scenario_code,
        voice_script_map=voice_script_map,
        voice_path_map=voice_path_map,
    )
    orig_compiled_vxml, _ = compile_scenario_to_vxml(
        orig_parsed,
        uui_resolver=uui_resolver,
        packet_resolver=packet_resolver,
        known_vars=known_vars,
    )

    new_xml_bytes, new_xml_text = apply_graph_edits_to_xml(original_xml_bytes, edited_graph)
    reparsed = parse_scenario_xml(
        new_xml_bytes,
        site_code=site_code,
        scenario_code=scenario_code,
        voice_script_map=voice_script_map,
        voice_path_map=voice_path_map,
    )
    new_vxml_text, _ = compile_scenario_to_vxml(
        reparsed,
        uui_resolver=uui_resolver,
        packet_resolver=packet_resolver,
        known_vars=known_vars,
    )

    # Verify compiled VXML is strictly well-formed XML
    vxml_parse_error: Optional[str] = None
    try:
        ET.fromstring(new_vxml_text.strip())
    except ET.ParseError as exc:
        vxml_parse_error = str(exc)

    xml_diff = "\n".join(
        difflib.unified_diff(
            orig_xml_text.lstrip("\ufeff").strip().splitlines(),
            new_xml_text.strip().splitlines(),
            fromfile=f"Original/{site_code}-{scenario_code}.xml",
            tofile=f"Edited/{site_code}-{scenario_code}.xml",
            lineterm="",
        )
    )
    vxml_diff = "\n".join(
        difflib.unified_diff(
            orig_compiled_vxml.strip().splitlines(),
            new_vxml_text.strip().splitlines(),
            fromfile=f"OriginalCompiled/{site_code}-{scenario_code}.vxml",
            tofile=f"EditedCompiled/{site_code}-{scenario_code}.vxml",
            lineterm="",
        )
    )

    golden_vs_ds = None
    if original_vxml_bytes:
        golden_vs_ds = compare_vxml_golden(
            site_code=site_code,
            scenario_code=scenario_code,
            reference_vxml_bytes=original_vxml_bytes,
            compiled_vxml_text=new_vxml_text,
            oracle_connected=oracle_connected,
        ).to_dict()

    error_warnings = [w.to_dict() for w in reparsed.warnings if w.severity == "error"]
    return {
        "site_code": site_code,
        "scenario_code": scenario_code,
        "valid": vxml_parse_error is None and len(error_warnings) == 0,
        "vxml_parse_error": vxml_parse_error,
        "xml_bytes_len": len(new_xml_bytes),
        "xml_text": new_xml_text,
        "vxml_text": new_vxml_text,
        "xml_diff": xml_diff[:24000],
        "vxml_diff": vxml_diff[:24000],
        "graph": reparsed.to_dict(include_raw=False),
        "golden_vs_ds": golden_vs_ds,
    }
