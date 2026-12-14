"""Deotis WISEPORTAL `.xml` scenario parser & static validator.

Handles all Deotis WISEPORTAL XML conventions:
- Automatic `euc-kr` / `utf-8` decoding
- `<tables>`, `<Link>`, `<Components>` dual-layer representation
- `<CALLTRANS4>/<CALLTANS>` intentional vendor typo preservation
- `FLOWDAY4` (8) & `FLOWTIME4` (9) branch conditions stored in `<Link Tag="...">`
- `@code|seq|kind|subkind|path|...` voice reference parsing (SelectVoice & ERR voices)
- BFS reachability from START4 (tablekind=0) to identify orphan nodes
- Holiday branch audit (`define` vs `holiday` missing warning)
"""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Set, Tuple


# Complete Deotis WISEPORTAL tablekind catalog (derived from Lang/korean.xml & production XMLs)
TABLEKIND_CATALOG: Dict[int, Dict[str, str]] = {
    0:  {"code": "START",          "label": "시작",            "category": "flow",      "tag": "START4"},
    1:  {"code": "PLAYVOICE",      "label": "음성재생",        "category": "voice",     "tag": "PLAYVOICE4"},
    2:  {"code": "FLOWDTMF",       "label": "DTMF분기",        "category": "voice",     "tag": "FLOWDTMF4"},
    3:  {"code": "INPUTDTMF",      "label": "DTMF입력",        "category": "voice",     "tag": "INPUTDTMF4"},
    4:  {"code": "FLOWDNIS",       "label": "DNIS분기",        "category": "branch",    "tag": "FLOWDNIS4"},
    5:  {"code": "CALLEND",        "label": "콜종료",          "category": "call",      "tag": "CALLEND4"},
    6:  {"code": "CALLTRANS",      "label": "콜전환",          "category": "call",      "tag": "CALLTRANS4"},
    7:  {"code": "CALLBACK",       "label": "콜백저장",        "category": "call",      "tag": "CALLBACK4"},
    8:  {"code": "FLOWDAY",        "label": "요일비교",        "category": "schedule",  "tag": "FLOWDAY4"},
    9:  {"code": "FLOWTIME",       "label": "시간비교",        "category": "schedule",  "tag": "FLOWTIME4"},
    10: {"code": "LINKSCENARIO",   "label": "시나리오연결",    "category": "flow",      "tag": "LINKSCENARIO4"},
    11: {"code": "FLOWCONDITION",  "label": "조건분기",        "category": "branch",    "tag": "FLOWCONDITION4"},
    12: {"code": "SERVERCONNECT",  "label": "서버연결",        "category": "server",    "tag": "SERVERCONNECT4"},
    13: {"code": "SERVERTCPIP",    "label": "서버통신",        "category": "server",    "tag": "SERVERTCPIP4"},
    14: {"code": "FLOWCOMPONENT",  "label": "컴포넌트분기",    "category": "branch",    "tag": "LINKCOMPONENT4"},
    15: {"code": "INPUTVARIABLE",  "label": "값입력",          "category": "data",      "tag": "INPUTVARIABLE4"},
    16: {"code": "VOICERECORD",    "label": "음성녹음",        "category": "voice",     "tag": "VOICERECORD4"},
    17: {"code": "CALLINFOCHECK",  "label": "콜정보체크",      "category": "call",      "tag": "CALLINFOCHECK4"},
    18: {"code": "INPUTUUI",       "label": "UUI입력",         "category": "data",      "tag": "INPUTUUI4"},
    19: {"code": "QUEUEIN",        "label": "큐인입",          "category": "call",      "tag": "QUEUEIN4"},
    20: {"code": "QUEUEWAIT",      "label": "큐대기",          "category": "call",      "tag": "QUEUEWAIT4"},
    21: {"code": "CALLROUTE",      "label": "콜분배",          "category": "call",      "tag": "CALLROUTE4"},
    22: {"code": "DESCRYPT",       "label": "DES암호화",       "category": "data",      "tag": "DESCRYPT4"},
    23: {"code": "SCENARIOFILE",   "label": "시나리오파일",    "category": "flow",      "tag": "SCENARIOFILE4"},
    24: {"code": "SCENARIOGROUP",  "label": "시나리오그룹",    "category": "flow",      "tag": "SCENARIOGROUP4"},
    25: {"code": "PASSWORDAUTH",   "label": "비밀번호인증",    "category": "data",      "tag": "PASSWORDAUTH4"},
    26: {"code": "VOICEINPUT",     "label": "음성입력",        "category": "voice",     "tag": "VOICEINPUT4"},
    27: {"code": "VOICERECOG",     "label": "음성인식",        "category": "voice",     "tag": "VOICERECOG4"},
    28: {"code": "EXTCALLTRANS",   "label": "외부호전환",      "category": "call",      "tag": "EXTCALLTRANS4"},
    29: {"code": "ACSSWITCH",      "label": "ACS스위치",       "category": "call",      "tag": "ACSSWITCH4"},
    30: {"code": "WEBINTERFACE",   "label": "웹인터페이스",    "category": "server",    "tag": "WEBINTERFACE4"},
    31: {"code": "DBINSERT",       "label": "DB인터페이스",    "category": "server",    "tag": "DBINSERT4"},
    32: {"code": "EMAILINTERFACE", "label": "이메일인터페이스","category": "server",    "tag": "EMAILINTERFACE4"},
    33: {"code": "ARRAYDTMF",      "label": "배열음성DTMF분기","category": "voice",     "tag": "ARRAYDTMF4"},
    34: {"code": "USERVXML",       "label": "유저VXML입력",    "category": "data",      "tag": "USERVXML4"},
    35: {"code": "ARRAYPLAYVOICE", "label": "배열음성재생",    "category": "voice",     "tag": "ARRAYPLAYVOICE4"},
    38: {"code": "INPUTVXML",      "label": "유저VXML입력",    "category": "data",      "tag": "INPUTVXML4"},
    40: {"code": "MEMO",           "label": "메모입력",        "category": "memo",      "tag": "INPUTDESCRIPTION4"},
    41: {"code": "SURVEYSTART",    "label": "설문시작",        "category": "survey",    "tag": "SURVEYSTART4"},
    42: {"code": "SURVEYDTMF",     "label": "설문진행(DTMF)",  "category": "survey",    "tag": "SURVEYDTMF4"},
    43: {"code": "SURVEYSCORE",    "label": "설문진행(SCORE)", "category": "survey",    "tag": "SURVEYSCORE4"},
    44: {"code": "SURVEYEND",      "label": "설문종료",        "category": "survey",    "tag": "SURVEYEND4"},
    45: {"code": "PLAYMOBILE",     "label": "모바일재생(송신)","category": "mobile",    "tag": "PLAYMOBILE4"},
    46: {"code": "SERVERMOBILE",   "label": "모바일수신(수신)","category": "mobile",    "tag": "SERVERMOBILE4"},
}

MEMO_TABLEKINDS: Set[int] = {40}
PLACEHOLDER_MEMOS = {"간단메모(60자)", ""}


def decode_wise_xml(raw_bytes: bytes) -> Tuple[str, str]:
    """Auto-detect encoding (`euc-kr` default vs `utf-8`) and decode cleanly."""
    head = raw_bytes[:256].decode("ascii", errors="ignore").lower()
    if "utf-8" in head or "utf8" in head:
        try:
            return raw_bytes.decode("utf-8-sig"), "utf-8"
        except UnicodeDecodeError:
            pass
    for enc in ("cp949", "euc-kr", "utf-8-sig"):
        try:
            return raw_bytes.decode(enc), ("euc-kr" if enc in ("cp949", "euc-kr") else "utf-8")
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode("cp949", errors="replace"), "euc-kr"


def encode_wise_xml(text: str, encoding: str = "euc-kr") -> bytes:
    """Encode XML/VXML back to Deotis-compatible `euc-kr` (cp949 superset) and align XML declaration."""
    is_cp949 = encoding.lower() in ("euc-kr", "euckr", "cp949")
    enc = "cp949" if is_cp949 else "utf-8"
    decl_enc = "euc-kr" if is_cp949 else "utf-8"
    aligned = re.sub(
        r'^(\ufeff?\s*<\?xml\s+version=["\'][^"\']+["\']\s+encoding=)(["\'])[^"\']+\2',
        rf'\1"{decl_enc}"',
        text,
        count=1,
        flags=re.IGNORECASE,
    )
    return aligned.encode(enc, errors="xmlcharrefreplace")


@dataclass
class VoiceRef:
    record_file_code: Optional[int]
    seq: int
    kind: str         # File | text | number | date | phone | ...
    subkind: str      # VOICE_FILE | VARIABLE | TTS | VOC_VAR | ...
    file_path: str    # e.g. sound/GS_retail/gs25_coupon-init.vce (or varname--suffix)
    var_name: str = ""
    front: str = ""
    back: str = ""
    source_field: str = "SelectVoice"  # SelectVoice | ErrInput | ErrTimeOver | ErrCountOver | WaitSound
    raw_entry: str = ""
    script_text: Optional[str] = None  # enriched from MASTER_RECORD_FILE.RECORD_FILE_DESC

    def to_dict(self) -> Dict[str, Any]:
        return {
            "record_file_code": self.record_file_code,
            "seq": self.seq,
            "kind": self.kind,
            "subkind": self.subkind,
            "file_path": self.file_path,
            "var_name": self.var_name,
            "front": self.front,
            "back": self.back,
            "source_field": self.source_field,
            "raw_entry": self.raw_entry,
            "script_text": self.script_text,
        }


@dataclass
class ScenarioEdge:
    id: str
    source: str
    target: str
    org_kind: int
    dst_kind: int
    text: str
    tag: str
    tag_type: str      # N | D | S | A | T | C | OTHER
    tag_index: str
    tag_value: str     # e.g. '1', '60101', 'normal', '09001230', ''
    condition: str
    condition_expr: str
    label: str
    enabled: bool = True
    points: List[Dict[str, float]] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "source": self.source,
            "target": self.target,
            "org_kind": self.org_kind,
            "dst_kind": self.dst_kind,
            "text": self.text,
            "tag": self.tag,
            "tag_type": self.tag_type,
            "tag_index": self.tag_index,
            "tag_value": self.tag_value,
            "condition": self.condition,
            "condition_expr": self.condition_expr,
            "label": self.label,
            "enabled": self.enabled,
            "points": self.points,
        }


@dataclass
class ScenarioNode:
    key: str
    tablekind: int
    kind_code: str
    kind_label: str
    category: str
    tabletext: str
    memo: str
    x: float
    y: float
    width: float
    height: float
    is_orphan: bool = False
    is_memo: bool = False
    component_tag: Optional[str] = None
    common: Dict[str, str] = field(default_factory=dict)
    properties: Dict[str, Dict[str, str]] = field(default_factory=dict)
    voices: List[VoiceRef] = field(default_factory=list)
    variables: List[Dict[str, str]] = field(default_factory=list)
    transfer_info: Optional[Dict[str, str]] = None
    link_scenario: Optional[str] = None
    link_component: Optional[Dict[str, str]] = None
    server_comm: Optional[Dict[str, Any]] = None
    mobile_play: Optional[Dict[str, str]] = None
    mobile_server: Optional[Dict[str, Any]] = None
    user_vxml: Optional[str] = None
    raw_xml: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return {
            "key": self.key,
            "tablekind": self.tablekind,
            "kind_code": self.kind_code,
            "kind_label": self.kind_label,
            "category": self.category,
            "tabletext": self.tabletext,
            "memo": self.memo,
            "x": self.x,
            "y": self.y,
            "width": self.width,
            "height": self.height,
            "is_orphan": self.is_orphan,
            "is_memo": self.is_memo,
            "component_tag": self.component_tag,
            "common": self.common,
            "properties": self.properties,
            "voices": [v.to_dict() for v in self.voices],
            "variables": self.variables,
            "transfer_info": self.transfer_info,
            "link_scenario": self.link_scenario,
            "link_component": self.link_component,
            "server_comm": self.server_comm,
            "mobile_play": self.mobile_play,
            "mobile_server": self.mobile_server,
            "user_vxml": self.user_vxml,
            "raw_xml": self.raw_xml,
        }


@dataclass
class ValidationWarning:
    code: str          # MISSING_HOLIDAY_BRANCH | ORPHAN_NODE | MISSING_VOICE_REF | MISSING_LINK_TARGET | EMPTY_VOICE_NODE
    severity: str      # warn | error | info
    node_key: Optional[str]
    message: str
    detail: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "code": self.code,
            "severity": self.severity,
            "node_key": self.node_key,
            "message": self.message,
            "detail": self.detail,
        }


@dataclass
class ParsedScenario:
    site_code: int
    scenario_code: int
    encoding: str
    scenario_flow: str
    start_key: Optional[str]
    nodes: List[ScenarioNode]
    edges: List[ScenarioEdge]
    warnings: List[ValidationWarning]
    start_err_defaults: Dict[str, str] = field(default_factory=dict)
    raw_xml: str = ""

    @property
    def node_map(self) -> Dict[str, ScenarioNode]:
        return {n.key: n for n in self.nodes}

    def to_dict(self, include_raw: bool = False) -> Dict[str, Any]:
        tablekind_counts: Dict[str, int] = {}
        orphan_count = 0
        voice_paths: Set[str] = set()
        linked_scenarios: Set[str] = set()
        for n in self.nodes:
            k = str(n.tablekind)
            tablekind_counts[k] = tablekind_counts.get(k, 0) + 1
            if n.is_orphan:
                orphan_count += 1
            for v in n.voices:
                if v.file_path:
                    voice_paths.add(v.file_path)
            if n.link_scenario:
                linked_scenarios.add(n.link_scenario)

        data: Dict[str, Any] = {
            "site_code": self.site_code,
            "scenario_code": self.scenario_code,
            "file_name": f"{self.site_code}-{self.scenario_code}.xml",
            "encoding": self.encoding,
            "scenario_flow": self.scenario_flow,
            "start_key": self.start_key,
            "stats": {
                "node_count": len(self.nodes),
                "edge_count": len(self.edges),
                "orphan_count": orphan_count,
                "warning_count": len(self.warnings),
                "unique_voice_count": len(voice_paths),
                "linked_scenarios": sorted(linked_scenarios),
                "tablekind_counts": tablekind_counts,
            },
            "nodes": [n.to_dict() for n in self.nodes],
            "edges": [e.to_dict() for e in self.edges],
            "warnings": [w.to_dict() for w in self.warnings],
            "start_err_defaults": self.start_err_defaults,
        }
        if include_raw:
            data["raw_xml"] = self.raw_xml
        return data


def parse_select_voice(raw_val: str, source_field: str = "SelectVoice") -> List[VoiceRef]:
    """Parse Deotis `@code|seq|File|VOICE_FILE|path.vce||9|음성파일||` entries."""
    if not raw_val or not raw_val.strip():
        return []
    refs: List[VoiceRef] = []
    chunks = [c for c in raw_val.split("@") if c.strip()]
    for idx, chunk in enumerate(chunks, start=1):
        parts = chunk.split("|")
        code_str = parts[0].strip() if len(parts) > 0 else ""
        code_int = int(code_str) if code_str.isdigit() else None
        seq_str = parts[1].strip() if len(parts) > 1 else str(idx)
        seq_int = int(seq_str) if seq_str.isdigit() else idx
        kind = parts[2].strip() if len(parts) > 2 else "File"
        subkind = parts[3].strip() if len(parts) > 3 else ""
        sub_up = subkind.upper()
        raw_p4 = parts[4] if len(parts) > 4 else ""
        path_or_val = raw_p4 if sub_up in ("TTS", "VARIABLE", "VOC_VAR") else raw_p4.strip()
        var_name = ""
        front = ""
        back = ""
        if sub_up in ("VARIABLE", "VOC_VAR") or (kind.lower() != "file" and sub_up != "TTS"):
            var_name = code_str if not code_str.isdigit() else raw_p4.split("-", 1)[0].strip()
            # Format: `{var_name}-{front}-{back}` (e.g. `coke_artunit10--박스`, `new_coke_artnam1-- 1번`)
            if raw_p4.startswith(var_name + "-"):
                rest = raw_p4[len(var_name) + 1:]
                if "-" in rest:
                    front, back = rest.split("-", 1)
                else:
                    front = rest
            elif "--" in raw_p4:
                _, back = raw_p4.split("--", 1)
        refs.append(
            VoiceRef(
                record_file_code=code_int,
                seq=seq_int,
                kind=kind,
                subkind=subkind,
                file_path=path_or_val,
                var_name=var_name,
                front=front,
                back=back,
                source_field=source_field,
                raw_entry="@" + chunk,
            )
        )
    return refs


def parse_input_vars(raw_val: str) -> List[Dict[str, str]]:
    """Parse `<InputVar value="@1|var|expr|0|0|변수입력@2|..." />`."""
    if not raw_val or not raw_val.strip():
        return []
    items: List[Dict[str, str]] = []
    for chunk in raw_val.split("@"):
        if not chunk.strip():
            continue
        parts = chunk.split("|")
        if len(parts) >= 3:
            items.append(
                {
                    "seq": parts[0].strip(),
                    "name": parts[1].strip(),
                    "expr": parts[2].strip(),
                    "flag1": parts[3].strip() if len(parts) > 3 else "0",
                    "flag2": parts[4].strip() if len(parts) > 4 else "0",
                    "desc": parts[5].strip() if len(parts) > 5 else "",
                }
            )
    return items


def _parse_packet_ref(raw_val: str) -> Optional[Dict[str, str]]:
    """Parse `@1000|1|PACKET|패킷명|1000||13|전문정의`."""
    if not raw_val or not raw_val.strip():
        return None
    chunk = raw_val.lstrip("@")
    parts = chunk.split("|")
    return {
        "packet_code": parts[0].strip() if len(parts) > 0 else "",
        "name": parts[3].strip() if len(parts) > 3 else "",
        "id": parts[4].strip() if len(parts) > 4 else (parts[0].strip() if parts else ""),
        "raw": raw_val,
    }


def _extract_condition_expr(cond_str: str) -> str:
    """Extract condition expression from Deotis Link Condition attribute.

    Format: `label|var||0|0|==|val|var == 'val'|`
    """
    if not cond_str:
        return ""
    parts = cond_str.split("|")
    if len(parts) >= 8 and parts[7].strip():
        return parts[7].strip()
    return cond_str.strip()


def _format_time_range(raw_t: str) -> str:
    digits = raw_t.strip()
    if len(digits) == 8 and digits.isdigit():
        return f"{digits[:4]}-{digits[4:]}"
    return digits


def _build_edge_label(tag_type: str, tag_value: str, text: str, condition_expr: str) -> str:
    if tag_type == "N":
        return text or "다음"
    if tag_type == "D":
        return f"DTMF {tag_value}" if tag_value else (text or "DTMF")
    if tag_type == "S":
        return f"DNIS {tag_value}" if tag_value else "이외(else)"
    if tag_type == "A":
        day_labels = {
            "normal": "평일(normal)",
            "saturday": "토요일(saturday)",
            "sunday": "일요일(sunday)",
            "holiday": "공휴일(holiday)",
            "define": "지정휴일(define)",
            "": "이외(else)",
        }
        return day_labels.get(tag_value.lower(), f"요일:{tag_value}")
    if tag_type == "T":
        return f"시간 {_format_time_range(tag_value)}" if tag_value else "이외(else)"
    if tag_type == "C":
        if not tag_value and not condition_expr:
            return "이외(else)"
        return text or condition_expr or f"조건 {tag_value}"
    return text or tag_value or ""


def _read_kv_children(elem: ET.Element) -> Dict[str, str]:
    out: Dict[str, str] = {}
    for ch in elem:
        val = ch.attrib.get("value")
        if val is None:
            val = (ch.text or "").strip()
        out[ch.tag] = val
    return out


def parse_scenario_xml(
    xml_bytes: bytes,
    site_code: int = 0,
    scenario_code: int = 0,
    voice_script_map: Optional[Dict[int, str]] = None,
    voice_path_map: Optional[Dict[str, Dict[str, Any]]] = None,
) -> ParsedScenario:
    """Parse a Deotis WISEPORTAL `.xml` scenario file into structured graph + metadata."""
    text, encoding = decode_wise_xml(xml_bytes)
    # Strip leading BOM / whitespace before XML declaration if any
    clean_text = text.lstrip("\ufeff").strip()
    root = ET.fromstring(clean_text)

    scenario_flow = root.attrib.get("ScenarioFlow", "0")

    # 1. Index <Components> by BOTH (itemkey, itemkind) AND fallback itemkey
    # (Deotis XML can contain stale ghost components with the same itemkey but a different itemkind!)
    comp_by_key_kind: Dict[Tuple[str, int], ET.Element] = {}
    comp_by_key: Dict[str, ET.Element] = {}
    comp_root = root.find("Components")
    if comp_root is not None:
        for comp_el in comp_root:
            key = comp_el.attrib.get("id")
            ikind = -1
            common_el = comp_el.find("COMMON")
            if common_el is not None:
                ik = common_el.find("itemkey")
                if ik is not None and ik.attrib.get("value"):
                    key = ik.attrib["value"]
                kind_el = common_el.find("itemkind")
                if kind_el is not None and (kind_el.attrib.get("value") or "").lstrip("-").isdigit():
                    ikind = int(kind_el.attrib["value"])
            if key:
                skey = str(key)
                if ikind >= 0:
                    comp_by_key_kind[(skey, ikind)] = comp_el
                comp_by_key.setdefault(skey, comp_el)

    # 2. Parse <tables>/<table>
    nodes: List[ScenarioNode] = []
    node_keys: Set[str] = set()
    start_key: Optional[str] = None
    start_err_defaults: Dict[str, str] = {}

    tables_root = root.find("tables")
    if tables_root is not None:
        for tbl in tables_root.findall("table"):
            key = str(tbl.attrib.get("key", "")).strip()
            if not key:
                continue
            node_keys.add(key)
            tk_raw = tbl.attrib.get("tablekind", "-1")
            tk = int(tk_raw) if tk_raw.lstrip("-").isdigit() else -1
            meta = TABLEKIND_CATALOG.get(
                tk,
                {"code": f"KIND_{tk}", "label": f"타입({tk})", "category": "other", "tag": ""},
            )
            if tk == 0 and start_key is None:
                start_key = key

            raw_memo = (tbl.attrib.get("memo") or "").strip()
            if raw_memo in PLACEHOLDER_MEMOS:
                raw_memo = ""

            comp_el = comp_by_key_kind.get((key, tk))
            if comp_el is None:
                comp_el = comp_by_key.get(key)
            common: Dict[str, str] = {}
            props: Dict[str, Dict[str, str]] = {}
            voices: List[VoiceRef] = []
            variables: List[Dict[str, str]] = []
            transfer_info: Optional[Dict[str, str]] = None
            link_scenario: Optional[str] = None
            link_component: Optional[Dict[str, str]] = None
            server_comm: Optional[Dict[str, Any]] = None
            mobile_play: Optional[Dict[str, str]] = None
            mobile_server: Optional[Dict[str, Any]] = None
            user_vxml: Optional[str] = None
            raw_comp_xml = ""

            if comp_el is not None:
                raw_comp_xml = ET.tostring(comp_el, encoding="unicode").strip()
                for sec in comp_el:
                    kv = _read_kv_children(sec)
                    if sec.tag == "COMMON":
                        common = kv
                    else:
                        props[sec.tag] = kv

                # Fallback memo from COMMON/itemtext if table memo empty
                if not raw_memo and common.get("itemtext", "").strip():
                    raw_memo = common["itemtext"].strip()

                if tk == 0 and "ERR" in props:
                    start_err_defaults = dict(props["ERR"])

                # Voice references from PLAYVOICE
                pv = props.get("PLAYVOICE", {})
                if pv.get("SelectVoice"):
                    voices.extend(parse_select_voice(pv["SelectVoice"], "SelectVoice"))

                # Voice references from ERR (only on non-START nodes or keep on START too)
                err = props.get("ERR", {})
                for ef in ("ErrInput", "ErrTimeOver", "ErrCountOver", "ErrDigitVoice"):
                    if err.get(ef):
                        voices.extend(parse_select_voice(err[ef], ef))

                # Variables from INPUTVARIABLE
                iv = props.get("INPUTVARIABLE", {})
                if iv.get("InputVar"):
                    variables = parse_input_vars(iv["InputVar"])

                # Call Transfer (<CALLTANS> vendor typo preserved!)
                ct = props.get("CALLTANS") or props.get("CALLTRANS")
                if ct:
                    transfer_info = {
                        "dn": ct.get("DN", ""),
                        "acd": ct.get("Acd", ""),
                        "pop_data": ct.get("PopData", ""),
                        "uui_token": ct.get("UUIToken", "|"),
                        "uui_type": ct.get("UUIType", "0"),
                        "transfer_mode": ct.get("TransferMode", "1"),
                        "transfer_reason": ct.get("TransferReason", ""),
                        "transfer_result": ct.get("TransferResult", ""),
                        "wait_sound": ct.get("WaitSound", ""),
                    }
                    if ct.get("WaitSound"):
                        voices.extend(parse_select_voice(ct["WaitSound"], "WaitSound"))

                # Link Scenario
                ls = props.get("LINKSCENARIO")
                if ls and ls.get("ScenarioFile"):
                    link_scenario = ls["ScenarioFile"].strip()

                # Link Component (tablekind=14, compiles inline as <goto link="@file#idx" />)
                lc = props.get("LINKCOMPONENT")
                if lc:
                    link_component = {
                        "type": lc.get("LinkComponentType", "0"),
                        "scenario_file": lc.get("ScenarioFile", "").strip(),
                        "component_index": lc.get("ComponentIndex", "").strip(),
                    }

                # Server TCP/IP Comm
                sc = props.get("SERVERTCPIP")
                if sc:
                    server_comm = {
                        "send_packet": _parse_packet_ref(sc.get("SendPacket", "")),
                        "recv_packet": _parse_packet_ref(sc.get("RecvPacket", "")),
                        "timeout": sc.get("TimeOut", "15"),
                        "connect": sc.get("Connect", "1"),
                        "close": sc.get("Close", "1"),
                        "send_token": sc.get("SendToken", "|"),
                        "recv_token": sc.get("ReceiveToken", "|"),
                        "recv_length_type": sc.get("RecvLengthType", "1"),
                        "recv_length": sc.get("RecvLength", "4"),
                        "async_stop": sc.get("ASYNCSTOP", "0"),
                        "async_timeout": sc.get("Asynctimeout", "15"),
                    }

                # Mobile Play (tablekind=45)
                pm = props.get("PLAYMOBILE")
                if pm:
                    mobile_play = {
                        "template_file": pm.get("SelectMobileTemplateFileName", "").strip(),
                        "template_string": pm.get("SelectMobileTemplateString", ""),
                    }

                # Mobile Server Receive (tablekind=46)
                sm = props.get("SERVERMOBILE")
                if sm:
                    mobile_server = {
                        "recv_packet": _parse_packet_ref(sm.get("RecvPacket", "")),
                        "timeout": sm.get("TimeOut", "60"),
                        "recv_token": sm.get("ReceiveToken", "|"),
                        "async_stop": sm.get("ASYNCSTOP", "0"),
                    }

                # User VXML (tablekind=38)
                uv = props.get("INPUTVXML")
                if uv and uv.get("UserMakeVxml") is not None:
                    user_vxml = uv.get("UserMakeVxml", "")

            # Enrich voice scripts from Oracle catalog if available
            if voices and (voice_script_map or voice_path_map):
                for v in voices:
                    if voice_script_map and v.record_file_code and v.record_file_code in voice_script_map:
                        v.script_text = voice_script_map[v.record_file_code]
                    elif voice_path_map and v.file_path:
                        norm_p = v.file_path.replace("\\", "/").lstrip("/").lower()
                        if norm_p in voice_path_map:
                            v.script_text = voice_path_map[norm_p].get("script_text")

            # Use <table> XML as raw_xml fallback for nodes without <Components> entry (FLOWDAY/FLOWTIME/FLOWDNIS)
            if not raw_comp_xml:
                raw_comp_xml = ET.tostring(tbl, encoding="unicode").strip()

            def _flt(attr: str, default: float) -> float:
                try:
                    return float(tbl.attrib.get(attr, default))
                except ValueError:
                    return default

            nodes.append(
                ScenarioNode(
                    key=key,
                    tablekind=tk,
                    kind_code=meta["code"],
                    kind_label=meta["label"],
                    category=meta["category"],
                    tabletext=(tbl.attrib.get("tabletext") or f"[{key}]{meta['label']}").strip(),
                    memo=raw_memo,
                    x=_flt("intx", 0.0),
                    y=_flt("inty", 0.0),
                    width=_flt("cx", 120.0),
                    height=_flt("cy", 51.0),
                    is_memo=(tk in MEMO_TABLEKINDS),
                    component_tag=comp_el.tag if comp_el is not None else meta.get("tag") or None,
                    common=common,
                    properties=props,
                    voices=voices,
                    variables=variables,
                    transfer_info=transfer_info,
                    link_scenario=link_scenario,
                    link_component=link_component,
                    server_comm=server_comm,
                    mobile_play=mobile_play,
                    mobile_server=mobile_server,
                    user_vxml=user_vxml,
                    raw_xml=raw_comp_xml,
                )
            )

    # 3. Parse <Link> elements
    edges: List[ScenarioEdge] = []
    adj: Dict[str, List[str]] = {}
    outgoing_edges: Dict[str, List[ScenarioEdge]] = {}

    for idx, lk in enumerate(root.findall("Link")):
        org_raw = lk.attrib.get("Org", "")
        dst_raw = lk.attrib.get("Dst", "")
        src = org_raw.split("|")[-1].strip() if "|" in org_raw else org_raw.strip()
        dst = dst_raw.split("|")[-1].strip() if "|" in dst_raw else dst_raw.strip()
        tag = lk.attrib.get("Tag", "")
        tag_parts = tag.split("|")
        tag_type = tag_parts[0].strip() if len(tag_parts) > 0 else "OTHER"
        tag_index = tag_parts[1].strip() if len(tag_parts) > 1 else str(idx)
        tag_value = tag_parts[2].strip() if len(tag_parts) > 2 else ""

        cond_raw = lk.attrib.get("Condition", "")
        cond_expr = _extract_condition_expr(cond_raw)
        text_lbl = (lk.attrib.get("Text") or lk.attrib.get("Tooltip") or "").strip()
        enabled = lk.attrib.get("Enabled", "true").lower() != "false"

        pts = []
        for pt in lk.findall("Point"):
            try:
                pts.append({"x": float(pt.attrib.get("X", 0)), "y": float(pt.attrib.get("Y", 0))})
            except ValueError:
                pass

        org_k = int(lk.attrib.get("OrgKind", "-1")) if lk.attrib.get("OrgKind", "-1").lstrip("-").isdigit() else -1
        dst_k = int(lk.attrib.get("DstKind", "-1")) if lk.attrib.get("DstKind", "-1").lstrip("-").isdigit() else -1

        edge = ScenarioEdge(
            id=f"e-{src}-{dst}-{idx}",
            source=src,
            target=dst,
            org_kind=org_k,
            dst_kind=dst_k,
            text=text_lbl,
            tag=tag,
            tag_type=tag_type,
            tag_index=tag_index,
            tag_value=tag_value,
            condition=cond_raw,
            condition_expr=cond_expr,
            label=_build_edge_label(tag_type, tag_value, text_lbl, cond_expr),
            enabled=enabled,
            points=pts,
        )
        edges.append(edge)
        outgoing_edges.setdefault(src, []).append(edge)
        if enabled:
            adj.setdefault(src, []).append(dst)

    # 4. Compute BFS reachability from START4 to flag orphan nodes
    reachable: Set[str] = set()
    if start_key:
        q: deque[str] = deque([start_key])
        reachable.add(start_key)
        while q:
            curr = q.popleft()
            for nxt in adj.get(curr, []):
                if nxt not in reachable:
                    reachable.add(nxt)
                    q.append(nxt)

    warnings: List[ValidationWarning] = []
    for n in nodes:
        if start_key and not n.is_memo and n.key not in reachable:
            n.is_orphan = True
            warnings.append(
                ValidationWarning(
                    code="ORPHAN_NODE",
                    severity="info",
                    node_key=n.key,
                    message=f"고아 노드 [{n.key}] {n.kind_label} — 시작 노드에서 도달 불가 (VXML 컴파일 시 제외)",
                    detail={"tablekind": n.tablekind, "label": n.tabletext},
                )
            )

        # Holiday branch check on FLOWDAY4 (tablekind=8)
        if n.tablekind == 8 and not n.is_orphan:
            day_vals = {
                e.tag_value.lower()
                for e in outgoing_edges.get(n.key, [])
                if e.enabled and e.tag_type == "A"
            }
            if "define" in day_vals and "holiday" not in day_vals:
                warnings.append(
                    ValidationWarning(
                        code="MISSING_HOLIDAY_BRANCH",
                        severity="warn",
                        node_key=n.key,
                        message=f"요일비교 [{n.key}] — 지정휴일(define)만 연결되고 공휴일(holiday) 분기 누락",
                        detail={"connected_days": sorted(day_vals)},
                    )
                )
            elif "holiday" in day_vals and "define" not in day_vals:
                warnings.append(
                    ValidationWarning(
                        code="MISSING_DEFINE_BRANCH",
                        severity="warn",
                        node_key=n.key,
                        message=f"요일비교 [{n.key}] — 공휴일(holiday)만 연결되고 지정휴일(define) 분기 누락",
                        detail={"connected_days": sorted(day_vals)},
                    )
                )

        # Empty voice check on PLAYVOICE4
        if n.tablekind == 1 and not n.is_orphan and not n.voices:
            warnings.append(
                ValidationWarning(
                    code="EMPTY_VOICE_NODE",
                    severity="warn",
                    node_key=n.key,
                    message=f"음성재생 [{n.key}] — 설정된 음성 파일 없음",
                )
            )

        # Missing voice catalog check (when Oracle voice catalog is supplied)
        if voice_path_map is not None and not n.is_orphan:
            for v in n.voices:
                if v.kind.lower() == "file" and v.file_path:
                    norm_p = v.file_path.replace("\\", "/").lstrip("/").lower()
                    if norm_p not in voice_path_map:
                        warnings.append(
                            ValidationWarning(
                                code="MISSING_VOICE_REF",
                                severity="warn",
                                node_key=n.key,
                                message=f"미등록 음성 참조 [{n.key}] — {v.file_path}",
                                detail={"file_path": v.file_path, "record_file_code": v.record_file_code},
                            )
                        )

    # Check broken edge targets
    for e in edges:
        if e.target not in node_keys:
            warnings.append(
                ValidationWarning(
                    code="MISSING_LINK_TARGET",
                    severity="error",
                    node_key=e.source,
                    message=f"끊어진 링크 [{e.source} -> {e.target}] — 대상 노드가 존재하지 않음",
                    detail={"edge_id": e.id, "target": e.target},
                )
            )

    return ParsedScenario(
        site_code=site_code,
        scenario_code=scenario_code,
        encoding=encoding,
        scenario_flow=scenario_flow,
        start_key=start_key,
        nodes=nodes,
        edges=edges,
        warnings=warnings,
        start_err_defaults=start_err_defaults,
        raw_xml=clean_text,
    )
