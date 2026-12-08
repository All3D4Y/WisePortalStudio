/**
 * Pure domain factory & client-side instant validator for WISE IVR Studio Editor.
 * Zero dependency on UI shell or React Flow rendering components.
 */
import { ScenarioEdgeDto, ScenarioNodeDto, ValidationWarningDto } from '../types/studio';

export interface PaletteNodeMeta {
  tablekind: number;
  code: string;
  label: string;
  category: string;
  tag: string;
  tier: 'core' | 'advanced';
  shortHint: string;
}

export const EDITOR_NODE_CATALOG: PaletteNodeMeta[] = [
  // Core tier (frequently used in 95%+ of production scenarios)
  { tablekind: 1,  code: 'PLAYVOICE',     label: '음성재생',        category: 'voice',    tag: 'PLAYVOICE4',        tier: 'core',     shortHint: '멘트·TTS 재생' },
  { tablekind: 2,  code: 'FLOWDTMF',      label: 'DTMF분기',        category: 'voice',    tag: 'FLOWDTMF4',         tier: 'core',     shortHint: '메뉴 번호 분기' },
  { tablekind: 3,  code: 'INPUTDTMF',     label: 'DTMF입력',        category: 'voice',    tag: 'INPUTDTMF4',        tier: 'core',     shortHint: '자리수 번호 입력' },
  { tablekind: 15, code: 'INPUTVARIABLE', label: '값입력',          category: 'data',     tag: 'INPUTVARIABLE4',    tier: 'core',     shortHint: '변수 할당·가공' },
  { tablekind: 11, code: 'FLOWCONDITION', label: '조건분기',        category: 'branch',   tag: 'FLOWCONDITION4',    tier: 'core',     shortHint: '변수 조건 분기' },
  { tablekind: 8,  code: 'FLOWDAY',       label: '요일비교',        category: 'schedule', tag: 'FLOWDAY4',          tier: 'core',     shortHint: '평일·주말·휴일' },
  { tablekind: 9,  code: 'FLOWTIME',      label: '시간비교',        category: 'schedule', tag: 'FLOWTIME4',         tier: 'core',     shortHint: '운영 시간대 분기' },
  { tablekind: 6,  code: 'CALLTRANS',     label: '콜전환',          category: 'call',     tag: 'CALLTRANS4',        tier: 'core',     shortHint: '상담사/RSI 호전환' },
  { tablekind: 5,  code: 'CALLEND',       label: '콜종료',          category: 'call',     tag: 'CALLEND4',          tier: 'core',     shortHint: '안내 후 통화 종료' },
  { tablekind: 10, code: 'LINKSCENARIO',  label: '시나리오연결',    category: 'flow',     tag: 'LINKSCENARIO4',     tier: 'core',     shortHint: '다른 .vxml 이동' },

  // Advanced tier (revealed on demand — Progressive Disclosure)
  { tablekind: 13, code: 'SERVERTCPIP',   label: '서버통신',        category: 'server',   tag: 'SERVERTCPIP4',      tier: 'advanced', shortHint: 'TCP 전문 송수신' },
  { tablekind: 4,  code: 'FLOWDNIS',      label: 'DNIS분기',        category: 'branch',   tag: 'FLOWDNIS4',         tier: 'advanced', shortHint: '대표번호별 분기' },
  { tablekind: 40, code: 'MEMO',          label: '메모입력',        category: 'memo',     tag: 'INPUTDESCRIPTION4', tier: 'advanced', shortHint: '캔버스 설명 메모' },
  { tablekind: 14, code: 'FLOWCOMPONENT', label: '컴포넌트분기',    category: 'branch',   tag: 'LINKCOMPONENT4',    tier: 'advanced', shortHint: '타 시나리오 폼 점프' },
  { tablekind: 45, code: 'PLAYMOBILE',    label: '모바일재생',      category: 'mobile',   tag: 'PLAYMOBILE4',       tier: 'advanced', shortHint: '보이는ARS 화면 송신' },
  { tablekind: 46, code: 'SERVERMOBILE',  label: '모바일수신',      category: 'mobile',   tag: 'SERVERMOBILE4',     tier: 'advanced', shortHint: '보이는ARS 데이터 수신' },
  { tablekind: 38, code: 'INPUTVXML',     label: '유저VXML입력',    category: 'data',     tag: 'INPUTVXML4',        tier: 'advanced', shortHint: '커스텀 VXML 삽입' },
  { tablekind: 7,  code: 'CALLBACK',      label: '콜백저장',        category: 'call',     tag: 'CALLBACK4',         tier: 'advanced', shortHint: '콜백 요청 저장' },
];

export const CORE_NODE_CATALOG = EDITOR_NODE_CATALOG.filter((n) => n.tier === 'core');
export const ADVANCED_NODE_CATALOG = EDITOR_NODE_CATALOG.filter((n) => n.tier === 'advanced');

export const DAY_BRANCH_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'normal', label: '평일 (normal)' },
  { value: 'saturday', label: '토요일 (saturday)' },
  { value: 'sunday', label: '일요일 (sunday)' },
  { value: 'holiday', label: '공휴일 (holiday)' },
  { value: 'define', label: '지정휴일 (define)' },
  { value: '', label: '이외 (else)' },
];

export const DTMF_KEY_OPTIONS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '*', '#', 'OVER', 'TIME', ''];

export function allocateNextNodeKey(nodes: ScenarioNodeDto[]): string {
  let maxId = 0;
  for (const n of nodes) {
    const num = Number(n.key);
    if (Number.isInteger(num) && num > maxId) maxId = num;
  }
  return String(maxId + 1);
}

export function allocateNextEdgeIndex(edges: ScenarioEdgeDto[]): number {
  let maxIdx = 0;
  for (const e of edges) {
    const num = Number(e.tag_index);
    if (Number.isInteger(num) && num > maxIdx) maxIdx = num;
  }
  return maxIdx + 1;
}

export function buildEdgeLabel(tagType: string, tagValue: string, text: string, conditionExpr: string): string {
  if (tagType === 'N') return text || '다음';
  if (tagType === 'D') {
    if (!tagValue) return '이외(else)';
    if (tagValue.toUpperCase() === 'OVER') return 'DTMF OVER';
    if (tagValue.toUpperCase() === 'TIME') return 'DTMF TIME';
    return `DTMF ${tagValue}`;
  }
  if (tagType === 'S') return tagValue ? `DNIS ${tagValue}` : '이외(else)';
  if (tagType === 'A') {
    const map: Record<string, string> = {
      normal: '평일(normal)',
      saturday: '토요일(saturday)',
      sunday: '일요일(sunday)',
      holiday: '공휴일(holiday)',
      define: '지정휴일(define)',
      '': '이외(else)',
    };
    return map[tagValue.toLowerCase()] || `요일:${tagValue}`;
  }
  if (tagType === 'T') {
    const d = tagValue.trim();
    if (!d) return '이외(else)';
    return d.length === 8 ? `시간 ${d.slice(0, 4)}-${d.slice(4)}` : `시간 ${d}`;
  }
  if (tagType === 'C') {
    if (!tagValue && !conditionExpr) return '이외(else)';
    return text || conditionExpr || `조건 ${tagValue}`;
  }
  return text || tagValue || '';
}

export function buildEdgeTag(tagType: string, tagIndex: string, tagValue: string): string {
  if (tagType === 'N') return `N|${tagIndex}|`;
  if (tagType === 'D') return `D|${tagIndex}|${tagValue}|`;
  return `${tagType}|${tagIndex}|${tagValue}`;
}

export function defaultTagTypeForSourceKind(tablekind: number): string {
  if (tablekind === 2 || tablekind === 3) return 'D';
  if (tablekind === 4) return 'S';
  if (tablekind === 8) return 'A';
  if (tablekind === 9) return 'T';
  if (tablekind === 11 || tablekind === 13 || tablekind === 15 || tablekind === 46) return 'C';
  return 'N';
}

export function createDefaultNode(
  tablekind: number,
  key: string,
  pos: { x: number; y: number }
): ScenarioNodeDto {
  const meta = EDITOR_NODE_CATALOG.find((m) => m.tablekind === tablekind) || {
    tablekind,
    code: `KIND_${tablekind}`,
    label: `타입(${tablekind})`,
    category: 'other',
    tag: `NODE_${tablekind}`,
    tier: 'advanced' as const,
    shortHint: '',
  };

  const base: ScenarioNodeDto = {
    key,
    tablekind,
    kind_code: meta.code,
    kind_label: meta.label,
    category: meta.category,
    tabletext: `[${key}]${meta.label}`,
    memo: '',
    x: Math.round(pos.x),
    y: Math.round(pos.y),
    width: 106.2656,
    height: 51,
    is_orphan: tablekind !== 0 && tablekind !== 40,
    is_memo: tablekind === 40,
    component_tag: [4, 8, 9].includes(tablekind) ? null : meta.tag,
    common: {
      itemkey: key,
      itemkind: String(tablekind),
      itemname: `[${key}]${meta.label}`,
      itemservicecode: '',
      itemservicename: '',
      itemtext: '',
      itemLocationMemory: '0',
      itemCTILink: 'false',
      itemReasonAtService: '0',
    },
    properties: {},
    voices: [],
    variables: [],
    transfer_info: null,
    link_scenario: null,
    link_component: null,
    server_comm: null,
    mobile_play: null,
    mobile_server: null,
    user_vxml: null,
    raw_xml: '',
  };

  if (tablekind === 1 || tablekind === 2 || tablekind === 3 || tablekind === 5 || tablekind === 6 || tablekind === 45) {
    base.properties.PLAYVOICE = {
      Async: '0',
      BargeinDTMF: '1',
      ClearDTMF: '0',
      BargeinSwitch: '0',
      SelectVoice: '',
      SelectVoiceCount: '0',
    };
  }
  if (tablekind === 2 || tablekind === 3) {
    base.properties.ERR = {
      ErrMaxTime: '5',
      ErrMaxCount: '3',
      ErrLastBargein: '0',
    };
  }
  if (tablekind === 2) {
    base.properties.FLOWDTMF = {
      VarName: '',
      BargeinDTMF: '1',
      BargeinSwitch: '0',
      PrevDTMF: '0',
      ClearDigitBuffer: '0',
    };
  } else if (tablekind === 3) {
    base.properties.INPUTDTMF = {
      VarName: '',
      VarLength: '4',
      EndDigits: '#',
      EndCheck: '1',
      BargeinDTMF: '1',
      Password: '0',
      ClearDigitBuffer: '0',
    };
  } else if (tablekind === 5) {
    base.properties.CALLEND = { LineKind: '2', ReSwitchCall: '0', ScenarioEnd: '0' };
  } else if (tablekind === 6) {
    base.transfer_info = {
      dn: '',
      acd: '',
      pop_data: '',
      uui_token: '|',
      uui_type: '0',
      transfer_mode: '1',
      transfer_reason: '',
      transfer_result: '',
      wait_sound: '',
    };
  } else if (tablekind === 10) {
    base.link_scenario = '';
    base.properties.LINKSCENARIO = { ScenarioFile: '', ReEnter: '0' };
  } else if (tablekind === 13) {
    base.server_comm = {
      send_packet: null,
      recv_packet: null,
      timeout: '15',
      connect: '1',
      close: '1',
      send_token: '|',
      recv_token: '|',
      recv_length_type: '1',
      recv_length: '4',
      async_stop: '1',
      async_timeout: '15',
    };
  } else if (tablekind === 14) {
    base.link_component = { type: '0', scenario_file: '', component_index: '' };
  } else if (tablekind === 38) {
    base.user_vxml = '';
  } else if (tablekind === 45) {
    base.mobile_play = { template_file: '#/index', template_string: '' };
  } else if (tablekind === 46) {
    base.mobile_server = { recv_packet: null, timeout: '60', recv_token: '|', async_stop: '1' };
  }

  return base;
}

export function createSmartEdge(
  sourceNode: ScenarioNodeDto,
  targetNode: ScenarioNodeDto,
  existingEdges: ScenarioEdgeDto[],
  override?: Partial<Pick<ScenarioEdgeDto, 'tag_type' | 'tag_value' | 'text' | 'condition_expr'>>
): ScenarioEdgeDto {
  const tagType = override?.tag_type || defaultTagTypeForSourceKind(sourceNode.tablekind);
  const outgoing = existingEdges.filter((e) => e.source === sourceNode.key && e.tag_type === tagType);
  const usedVals = new Set(outgoing.map((e) => e.tag_value.toLowerCase()));

  let tagValue = override?.tag_value;
  let text = override?.text || '';
  let condExpr = override?.condition_expr || '';

  if (tagValue === undefined) {
    if (tagType === 'D') {
      if (sourceNode.tablekind === 3) {
        tagValue = usedVals.has('') ? (usedVals.has('over') ? '#' : 'OVER') : '';
      } else {
        const nextDigit = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '*', '#', 'OVER', ''].find(
          (k) => !usedVals.has(k.toLowerCase())
        );
        tagValue = nextDigit ?? '1';
      }
    } else if (tagType === 'A') {
      const preferred = usedVals.has('define') && !usedVals.has('holiday')
        ? ['holiday', 'normal', 'saturday', 'sunday', '']
        : ['normal', 'saturday', 'sunday', 'holiday', 'define', ''];
      tagValue = preferred.find((d) => !usedVals.has(d)) ?? '';
    } else if (tagType === 'T') {
      tagValue = usedVals.size === 0 ? '09001800' : '';
    } else if (tagType === 'S') {
      tagValue = '';
    } else if (tagType === 'C') {
      tagValue = '';
    } else {
      tagValue = '';
    }
  }

  const nextIdx = String(allocateNextEdgeIndex(existingEdges));
  const tag = buildEdgeTag(tagType, nextIdx, tagValue);

  if (!text) {
    if (tagType === 'N') text = '다음';
    else if (tagType === 'D') text = tagValue ? `DTMF : ${tagValue}` : '이외';
    else if (tagType === 'A') text = tagValue ? `Day : ${tagValue}` : 'Day : 이외';
    else if (tagType === 'T') text = tagValue.length === 8 ? `Time : ${tagValue.slice(0, 2)}-${tagValue.slice(4, 6)}` : 'Time : 이외';
    else if (tagType === 'S') text = tagValue ? `DNIS : ${tagValue}` : '이외';
    else if (tagType === 'C') text = condExpr || '조건외(else)';
  }

  return {
    id: `e-${sourceNode.key}-${targetNode.key}-${nextIdx}-${Math.random().toString(36).slice(2, 6)}`,
    source: sourceNode.key,
    target: targetNode.key,
    org_kind: sourceNode.tablekind,
    dst_kind: targetNode.tablekind,
    text,
    tag,
    tag_type: tagType,
    tag_index: nextIdx,
    tag_value: tagValue,
    condition: condExpr ? `${text || condExpr}|||||||${condExpr}|` : '',
    condition_expr: condExpr,
    label: buildEdgeLabel(tagType, tagValue, text, condExpr),
    enabled: true,
    points: [],
  };
}

/**
 * Instant client-side BFS reachability & core static validation (<1ms).
 * Keeps orphan badges, holiday branch warnings, and broken link checks live during editing.
 */
export function recomputeGraphValidation(
  nodes: ScenarioNodeDto[],
  edges: ScenarioEdgeDto[],
  startKey: string | null
): { nodes: ScenarioNodeDto[]; warnings: ValidationWarningDto[] } {
  const keySet = new Set(nodes.map((n) => n.key));
  const adj = new Map<string, string[]>();
  const outBySource = new Map<string, ScenarioEdgeDto[]>();

  for (const e of edges) {
    const arr = outBySource.get(e.source) || [];
    arr.push(e);
    outBySource.set(e.source, arr);
    if (e.enabled) {
      const targets = adj.get(e.source) || [];
      targets.push(e.target);
      adj.set(e.source, targets);
    }
  }

  const resolvedStart = startKey && keySet.has(startKey) ? startKey : nodes.find((n) => n.tablekind === 0)?.key || null;
  const reachable = new Set<string>();
  if (resolvedStart) {
    const q: string[] = [resolvedStart];
    reachable.add(resolvedStart);
    while (q.length > 0) {
      const curr = q.shift()!;
      for (const nxt of adj.get(curr) || []) {
        if (keySet.has(nxt) && !reachable.has(nxt)) {
          reachable.add(nxt);
          q.push(nxt);
        }
      }
    }
  }

  const warnings: ValidationWarningDto[] = [];
  const nextNodes = nodes.map((n) => {
    const isOrphan = Boolean(resolvedStart && !n.is_memo && !reachable.has(n.key));
    const updated = n.is_orphan === isOrphan ? n : { ...n, is_orphan: isOrphan };

    if (isOrphan) {
      warnings.push({
        code: 'ORPHAN_NODE',
        severity: 'info',
        node_key: n.key,
        message: `고아 노드 [${n.key}] ${n.kind_label} — 시작 노드에서 도달 불가 (VXML 컴파일 시 제외)`,
      });
    }

    if (n.tablekind === 8 && !isOrphan) {
      const days = new Set(
        (outBySource.get(n.key) || [])
          .filter((e) => e.enabled && e.tag_type === 'A')
          .map((e) => e.tag_value.toLowerCase())
      );
      if (days.has('define') && !days.has('holiday')) {
        warnings.push({
          code: 'MISSING_HOLIDAY_BRANCH',
          severity: 'warn',
          node_key: n.key,
          message: `요일비교 [${n.key}] — 지정휴일(define)만 연결되고 공휴일(holiday) 분기 누락`,
        });
      } else if (days.has('holiday') && !days.has('define')) {
        warnings.push({
          code: 'MISSING_DEFINE_BRANCH',
          severity: 'warn',
          node_key: n.key,
          message: `요일비교 [${n.key}] — 공휴일(holiday)만 연결되고 지정휴일(define) 분기 누락`,
        });
      }
    }

    if (n.tablekind === 1 && !isOrphan && n.voices.filter((v) => v.source_field === 'SelectVoice').length === 0) {
      warnings.push({
        code: 'EMPTY_VOICE_NODE',
        severity: 'warn',
        node_key: n.key,
        message: `음성재생 [${n.key}] — 설정된 음성 파일 없음`,
      });
    }

    return updated;
  });

  for (const e of edges) {
    if (!keySet.has(e.target)) {
      warnings.push({
        code: 'MISSING_LINK_TARGET',
        severity: 'error',
        node_key: e.source,
        message: `끊어진 링크 [${e.source} -> ${e.target}] — 대상 노드가 존재하지 않음`,
      });
    }
  }

  return { nodes: nextNodes, warnings };
}
