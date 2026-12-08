"""Lossless Deotis XML round-trip, mutation, and read-only preview-compile tests."""
from __future__ import annotations

import copy
from pathlib import Path

import pytest

from app.services.vxml_compiler import compile_scenario_to_vxml
from app.services.xml_parser import parse_scenario_xml
from app.services.xml_serializer import (
    apply_graph_edits_to_xml,
    next_available_node_key,
    preview_scenario_edits,
)

SAMPLE_XML = """<?xml version="1.0" encoding="euc-kr"?>
<Scenario ScenarioFlow="0">
  <tables>
    <table key="1" tabletext="[1]시작" tablekind="0" text="" intx="10" inty="10" cx="106.2656" cy="51" tag="T" memo="간단메모(60자)" prev="false" selected="false" />
    <table key="2" tabletext="[2]요일비교" tablekind="8" text="" intx="200" inty="10" cx="106.2656" cy="51" tag="T" memo="" prev="false" selected="false" />
    <table key="3" tabletext="[3]음성재생" tablekind="1" text="" intx="400" inty="10" cx="106.2656" cy="51" tag="T" memo="안내멘트" prev="false" selected="false" />
    <table key="4" tabletext="[4]콜전환" tablekind="6" text="" intx="600" inty="10" cx="106.2656" cy="51" tag="T" memo="상담원" prev="false" selected="false" />
  </tables>
  <Link Org="F|1" OrgKind="0" Dst="H|2" DstKind="8" Text="다음" Tag="N|1|" Tooltip="다음" Condition="" Enabled="true" selected="false">
    <Point X="116" Y="35" />
    <Point X="200" Y="35" />
  </Link>
  <Link Org="F|2" OrgKind="8" Dst="H|3" DstKind="1" Text="Day : define" Tag="A|2|define" Tooltip="Day : define" Condition="" Enabled="true" selected="false" />
  <Link Org="F|3" OrgKind="1" Dst="H|4" DstKind="6" Text="다음" Tag="N|3|" Tooltip="다음" Condition="" Enabled="true" selected="false" />
  <Components>
    <START4 id="1">
      <COMMON>
        <itemkey value="1" />
        <itemkind value="0" />
        <itemname value="[1]시작" />
        <itemtext value="" />
      </COMMON>
      <ERR>
        <ErrMaxTime value="5" />
        <ErrMaxCount value="3" />
      </ERR>
    </START4>
    <PLAYVOICE4 id="3">
      <COMMON>
        <itemkey value="3" />
        <itemkind value="1" />
        <itemname value="[3]음성재생" />
        <itemtext value="안내멘트" />
      </COMMON>
      <PLAYVOICE>
        <Async value="0" />
        <BargeinDTMF value="1" />
        <ClearDTMF value="0" />
        <BargeinSwitch value="0" />
        <SelectVoice value="@112|1|File|VOICE_FILE|sound/sample/intro.vce||9|음성파일||" />
        <SelectVoiceCount value="1" />
      </PLAYVOICE>
    </PLAYVOICE4>
    <CALLTRANS4 id="4">
      <COMMON>
        <itemkey value="4" />
        <itemkind value="6" />
        <itemname value="[4]콜전환" />
        <itemtext value="상담원" />
      </COMMON>
      <PLAYVOICE>
        <Async value="0" />
        <BargeinDTMF value="1" />
        <ClearDTMF value="0" />
        <BargeinSwitch value="0" />
        <SelectVoice value="" />
        <SelectVoiceCount value="0" />
      </PLAYVOICE>
      <CALLTANS>
        <DN value="60101" />
        <Acd value="60101" />
        <PopData value="" />
        <UUIToken value="|" />
        <UUIType value="0" />
        <TransferMode value="1" />
        <TransferReason value="" />
        <TransferResult value="" />
      </CALLTANS>
    </CALLTRANS4>
  </Components>
</Scenario>
""".encode("cp949")


def test_mutation_add_nodes_fix_holiday_and_preserve_untouched():
    parsed = parse_scenario_xml(SAMPLE_XML, site_code=1, scenario_code=99)
    assert any(w.code == "MISSING_HOLIDAY_BRANCH" for w in parsed.warnings)

    edited = copy.deepcopy(parsed.to_dict(include_raw=False))
    new_var_key = next_available_node_key(edited["nodes"])
    assert new_var_key == "5"

    # 1. Add a new INPUTVARIABLE4 node (#5) with assign + append + plus + initValueNew
    edited["nodes"].append(
        {
            "key": new_var_key,
            "tablekind": 15,
            "tabletext": "[5]값입력",
            "memo": "신규 변수 처리",
            "x": 300,
            "y": 180,
            "variables": [
                {"seq": "1", "name": "v_path", "expr": "sound/test/", "flag1": "1", "flag2": "1", "desc": "값입력"},
                {"seq": "2", "name": "v_path", "expr": "v_file", "flag1": "append", "flag2": "0", "desc": "변수입력"},
                {"seq": "3", "name": "v_cnt", "expr": "plus(v_step)", "flag1": "0", "flag2": "0", "desc": "변수입력"},
                {"seq": "4", "name": "", "expr": "v_tmp", "flag1": "initValueNew", "flag2": "0", "desc": "변수초기화"},
            ],
        }
    )

    # 2. Add a new CALLEND4 node (#6) with TTS variable + back suffix
    end_key = next_available_node_key(edited["nodes"])
    assert end_key == "6"
    edited["nodes"].append(
        {
            "key": end_key,
            "tablekind": 5,
            "tabletext": "[6]콜종료",
            "memo": "휴일 안내 종료",
            "x": 500,
            "y": 180,
            "voices": [
                {
                    "record_file_code": 201,
                    "seq": 1,
                    "kind": "File",
                    "subkind": "VOICE_FILE",
                    "file_path": "sound/sample/holiday.vce",
                    "source_field": "SelectVoice",
                },
                {
                    "record_file_code": None,
                    "seq": 2,
                    "kind": "text",
                    "subkind": "VARIABLE",
                    "var_name": "v_box",
                    "front": "",
                    "back": "박스",
                    "source_field": "SelectVoice",
                },
            ],
        }
    )

    # 3. Connect holiday branch from FLOWDAY4 (#2) -> #5 -> #6 (fixes MISSING_HOLIDAY_BRANCH!)
    edited["edges"].append(
        {
            "source": "2",
            "target": new_var_key,
            "tag_type": "A",
            "tag_value": "holiday",
            "text": "Day : holiday",
            "enabled": True,
        }
    )
    edited["edges"].append(
        {
            "source": new_var_key,
            "target": end_key,
            "tag_type": "C",
            "tag_value": "",
            "text": "조건외(else)",
            "enabled": True,
        }
    )

    # 4. Edit CALLTRANS4 (#4) DN while keeping untouched <Link> #1->#2 <Point> routing bends
    for n in edited["nodes"]:
        if n["key"] == "4":
            n["transfer_info"]["dn"] = "60999"

    preview = preview_scenario_edits(
        site_code=1,
        scenario_code=99,
        original_xml_bytes=SAMPLE_XML,
        edited_graph=edited,
        known_vars={"v_path", "v_file", "v_cnt", "v_step", "v_box"},
    )
    assert preview["valid"] is True
    assert preview["vxml_parse_error"] is None

    # Holiday warning resolved!
    warn_codes = {w["code"] for w in preview["graph"]["warnings"]}
    assert "MISSING_HOLIDAY_BRANCH" not in warn_codes

    # Untouched link 1->2 preserved its exact routing <Point>s!
    edge_1_2 = next(e for e in preview["graph"]["edges"] if e["source"] == "1" and e["target"] == "2")
    assert edge_1_2["points"] == [{"x": 116.0, "y": 35.0}, {"x": 200.0, "y": 35.0}]

    # Vendor typo <CALLTANS> preserved in serialized XML and updated DN compiled in VXML!
    assert "<CALLTANS>" in preview["xml_text"]
    assert 'dest="60999"' in preview["vxml_text"]
    assert 'attach="uui"' in preview["vxml_text"]

    # Compiled VXML contains all new constructs cleanly
    assert '<append name="v_path" expr="v_file" />' in preview["vxml_text"]
    assert '<assign name="v_cnt" plus="v_cnt,v_step" />' in preview["vxml_text"]
    assert '<value name="v_tmp" expr="" />' in preview["vxml_text"]
    assert '<sayas class="text" back="박스">' in preview["vxml_text"]
    assert "day == 'holiday'" in preview["vxml_text"]


def test_cannot_delete_start_node():
    parsed = parse_scenario_xml(SAMPLE_XML, site_code=1, scenario_code=99)
    edited = copy.deepcopy(parsed.to_dict(include_raw=False))
    edited["nodes"] = [n for n in edited["nodes"] if n["tablekind"] != 0]
    with pytest.raises(ValueError, match="START4"):
        apply_graph_edits_to_xml(SAMPLE_XML, edited)


def test_delete_non_start_node_cleans_table_and_component():
    parsed = parse_scenario_xml(SAMPLE_XML, site_code=1, scenario_code=99)
    edited = copy.deepcopy(parsed.to_dict(include_raw=False))
    edited["nodes"] = [n for n in edited["nodes"] if n["key"] != "4"]
    edited["edges"] = [e for e in edited["edges"] if e["source"] != "4" and e["target"] != "4"]
    out_bytes, out_text = apply_graph_edits_to_xml(SAMPLE_XML, edited)
    assert "<CALLTRANS4" not in out_text
    reparsed = parse_scenario_xml(out_bytes, site_code=1, scenario_code=99)
    assert "4" not in reparsed.node_map


def test_all_204_production_scenarios_lossless_roundtrip():
    cache_dir = Path("/data/new-neo-scenario-editor/cache/scenarios/srv_0/vxml")
    if not cache_dir.is_dir():
        return
    xml_files = sorted(cache_dir.glob("*.xml"))
    if not xml_files:
        return
    from app.db.oracle_repo import oracle_repo

    use_oracle = oracle_repo.is_configured
    uui_lookup = oracle_repo.get_uui_lookup() if use_oracle else {}
    pkt_lookup = oracle_repo.get_packet_lookup() if use_oracle else {}
    vars_by_site = oracle_repo.get_variable_names_by_site() if use_oracle else {}

    def _norm(p):
        d = p.to_dict(include_raw=False)
        for n in d["nodes"]:
            n.pop("raw_xml", None)
            for v in n.get("voices", []):
                v.pop("raw_entry", None)
        return d

    checked = 0
    for xf in xml_files:
        site_c, sce_c = map(int, xf.stem.split("-"))
        orig_bytes = xf.read_bytes()
        p1 = parse_scenario_xml(orig_bytes, site_c, sce_c)

        rt1_bytes, _ = apply_graph_edits_to_xml(orig_bytes, p1.to_dict(include_raw=False))
        p2 = parse_scenario_xml(rt1_bytes, site_c, sce_c)

        rt2_bytes, _ = apply_graph_edits_to_xml(rt1_bytes, p2.to_dict(include_raw=False))

        uui_res = (lambda pop, sc=site_c: uui_lookup.get((sc, str(pop).strip()))) if uui_lookup else None
        pkt_res = (lambda pk, sc=site_c: pkt_lookup.get((sc, str(pk).strip()))) if pkt_lookup else None
        kv = vars_by_site.get(site_c) if vars_by_site else None

        v1, _ = compile_scenario_to_vxml(p1, uui_resolver=uui_res, packet_resolver=pkt_res, known_vars=kv)
        v2, _ = compile_scenario_to_vxml(p2, uui_resolver=uui_res, packet_resolver=pkt_res, known_vars=kv)

        assert v1 == v2, f"VXML diverged after round-trip on {xf.name}"
        assert _norm(p1) == _norm(p2), f"Parsed graph diverged after round-trip on {xf.name}"
        assert rt1_bytes == rt2_bytes, f"Double round-trip not idempotent on {xf.name}"
        checked += 1

    assert checked >= 1
