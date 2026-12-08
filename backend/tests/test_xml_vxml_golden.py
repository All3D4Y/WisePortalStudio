from pathlib import Path
from app.services.xml_parser import parse_scenario_xml
from app.services.vxml_compiler import compile_scenario_to_vxml, compare_vxml_golden, deotis_cond_escape


def test_deotis_cond_operator_replacement():
    assert deotis_cond_escape("input_date >= '20260822'") == "input_date )= '20260822'"
    assert deotis_cond_escape("cnt < 3") == "cnt ( 3"
    assert deotis_cond_escape("a <= 5 and b > 1") == "a (= 5 and b ) 1"


def test_parse_orphan_and_holiday_warning():
    sample_xml = """<?xml version="1.0" encoding="euc-kr"?>
<Scenario ScenarioFlow="0">
  <tables>
    <table key="1" tabletext="[1]시작" tablekind="0" intx="10" inty="10" cx="100" cy="51" memo="" />
    <table key="2" tabletext="[2]요일비교" tablekind="8" intx="200" inty="10" cx="100" cy="51" memo="" />
    <table key="3" tabletext="[3]음성재생" tablekind="1" intx="400" inty="10" cx="100" cy="51" memo="" />
    <table key="99" tabletext="[99]콜종료" tablekind="5" intx="400" inty="200" cx="100" cy="51" memo="고아" />
  </tables>
  <Link Org="F|1" OrgKind="0" Dst="H|2" DstKind="8" Text="다음" Tag="N|1|" Condition="" Enabled="true" />
  <Link Org="F|2" OrgKind="8" Dst="H|3" DstKind="1" Text="Day : define" Tag="A|2|define" Condition="" Enabled="true" />
  <Components>
    <START4 id="1"><COMMON><itemkey value="1"/><itemkind value="0"/></COMMON><ERR/></START4>
    <PLAYVOICE4 id="3">
      <COMMON><itemkey value="3"/><itemkind value="1"/></COMMON>
      <PLAYVOICE><SelectVoice value="@112|1|File|VOICE_FILE|sound/lottegfr/file.vce||9|음성파일||"/></PLAYVOICE>
    </PLAYVOICE4>
    <CALLEND4 id="99"><COMMON><itemkey value="99"/><itemkind value="5"/></COMMON><PLAYVOICE/><CALLEND/></CALLEND4>
  </Components>
</Scenario>
""".encode("cp949")

    parsed = parse_scenario_xml(sample_xml, site_code=1, scenario_code=99)
    assert parsed.start_key == "1"
    nmap = parsed.node_map
    assert nmap["99"].is_orphan is True
    assert nmap["3"].is_orphan is False
    assert nmap["3"].voices[0].record_file_code == 112
    assert nmap["3"].voices[0].file_path == "sound/lottegfr/file.vce"

    warn_codes = {w.code for w in parsed.warnings}
    assert "ORPHAN_NODE" in warn_codes
    assert "MISSING_HOLIDAY_BRANCH" in warn_codes

    vxml, forms = compile_scenario_to_vxml(parsed)
    assert "99" not in forms  # Orphan excluded from VXML
    assert "2" in forms and "3" in forms
    assert "day == 'define'" in vxml
    assert '<form id="next" memory="false" />' in vxml


def test_cached_production_scenarios_golden_regression():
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

    total_ref = 0
    total_matched = 0
    for xf in xml_files:
        vf = xf.with_suffix(".vxml")
        if not vf.is_file():
            continue
        site_c, sce_c = map(int, xf.stem.split("-"))
        parsed = parse_scenario_xml(xf.read_bytes(), site_c, sce_c)

        uui_res = (
            (lambda pop, sc=site_c: uui_lookup.get((sc, str(pop).strip())) or next((v for (_, k), v in uui_lookup.items() if k == str(pop).strip()), None))
            if uui_lookup
            else None
        )
        pkt_res = (
            (lambda pk, sc=site_c: pkt_lookup.get((sc, str(pk).strip())) or next((v for (_, k), v in pkt_lookup.items() if k == str(pk).strip()), None))
            if pkt_lookup
            else None
        )
        compiled, _ = compile_scenario_to_vxml(parsed, uui_resolver=uui_res, packet_resolver=pkt_res)
        gt = compare_vxml_golden(site_c, sce_c, vf.read_bytes(), compiled, oracle_connected=use_oracle)
        total_ref += gt.total_ref_forms
        total_matched += gt.structural_match_forms
    if total_ref > 0:
        rate = (total_matched / total_ref) * 100.0
        assert rate >= 88.0, f"Production 204-scenario golden match rate dropped below 88%: {rate:.2f}%"
