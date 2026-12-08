/**
 * Semantic Graph Diff Engine for Visual Before/After Scenario Comparison.
 *
 * Intentionally IGNORES layout/visual-only changes:
 * - Node x / y / width / height coordinates
 * - Edge routing bend points
 * - Visual editor node groups (collapsed/expanded frames)
 *
 * Highlights ONLY real scenario-affecting changes:
 * - Node additions, removals, and property/voice/variable/transfer/packet/memo edits
 * - Edge additions, removals, target/condition/DTMF/time/day/enabled edits
 */
import { ScenarioEdgeDto, ScenarioNodeDto, VoiceRefDto } from '../types/studio';
import { EditorGraphState } from './commandHistory';

export type DiffStatus = 'added' | 'removed' | 'modified' | 'unchanged';

export interface FieldChangeItem {
  field: string;
  before: string;
  after: string;
}

export interface NodeSemanticDiff {
  kind: 'node';
  key: string;
  status: Exclude<DiffStatus, 'unchanged'>;
  title: string;
  beforeNode: ScenarioNodeDto | null;
  afterNode: ScenarioNodeDto | null;
  changes: FieldChangeItem[];
}

export interface EdgeSemanticDiff {
  kind: 'edge';
  id: string;
  status: Exclude<DiffStatus, 'unchanged'>;
  title: string;
  beforeEdge: ScenarioEdgeDto | null;
  afterEdge: ScenarioEdgeDto | null;
  changes: FieldChangeItem[];
}

export type SemanticChangeEntry = NodeSemanticDiff | EdgeSemanticDiff;

export interface SemanticGraphDiff {
  nodeStatusByKey: Record<string, DiffStatus>;
  edgeStatusById: Record<string, DiffStatus>;
  nodeDiffs: NodeSemanticDiff[];
  edgeDiffs: EdgeSemanticDiff[];
  allChanges: SemanticChangeEntry[];
  summary: {
    addedNodes: number;
    removedNodes: number;
    modifiedNodes: number;
    addedEdges: number;
    removedEdges: number;
    modifiedEdges: number;
    totalChanges: number;
  };
  hasSemanticChanges: boolean;
}

function normStr(v: unknown): string {
  return String(v ?? '').trim();
}

function summarizeVoice(v: VoiceRefDto): string {
  const sf = v.source_field && v.source_field !== 'SelectVoice' ? `[${v.source_field}] ` : '';
  const body = v.file_path || v.var_name || '(빈 항목)';
  const script = v.script_text ? ` "${v.script_text.slice(0, 26)}"` : '';
  const back = v.back ? ` +${v.back}` : '';
  return `${sf}${body}${script}${back}`;
}

function canonicalVoices(voices: VoiceRefDto[]): string {
  return JSON.stringify(
    (voices || []).map((v) => ({
      sf: normStr(v.source_field || 'SelectVoice'),
      k: normStr(v.kind).toLowerCase(),
      sk: normStr(v.subkind),
      fp: normStr(v.file_path),
      vn: normStr(v.var_name),
      fr: normStr(v.front),
      bk: normStr(v.back),
    }))
  );
}

function formatVoiceList(voices: VoiceRefDto[]): string {
  if (!voices || voices.length === 0) return '(없음)';
  return voices.map((v, i) => `${i + 1}. ${summarizeVoice(v)}`).join('\n');
}

function canonicalVars(vars: Array<Record<string, string>>): string {
  return JSON.stringify(
    (vars || []).map((v) => ({
      n: normStr(v.name),
      e: normStr(v.expr),
      f1: normStr(v.flag1),
      f2: normStr(v.flag2),
    }))
  );
}

function formatVarList(vars: Array<Record<string, string>>): string {
  if (!vars || vars.length === 0) return '(없음)';
  return vars
    .map((v) => {
      if (v.flag1 === 'initValueNew') return `초기화(${v.expr || v.name})`;
      if (v.flag1 === 'append') return `${v.name} += ${v.expr}`;
      return `${v.name} = ${v.expr}`;
    })
    .join('\n');
}

function compareNodeFields(b: ScenarioNodeDto, a: ScenarioNodeDto): FieldChangeItem[] {
  const changes: FieldChangeItem[] = [];
  const pushIfDiff = (field: string, bv: string, av: string) => {
    if (bv !== av) {
      changes.push({ field, before: bv || '(없음)', after: av || '(없음)' });
    }
  };

  if (b.tablekind !== a.tablekind) {
    pushIfDiff('노드 유형', `${b.kind_label} (${b.tablekind})`, `${a.kind_label} (${a.tablekind})`);
  }
  pushIfDiff('메모 / 설명', normStr(b.memo), normStr(a.memo));

  if (canonicalVoices(b.voices) !== canonicalVoices(a.voices)) {
    pushIfDiff('안내 음성 · TTS', formatVoiceList(b.voices), formatVoiceList(a.voices));
  }

  if (canonicalVars(b.variables) !== canonicalVars(a.variables)) {
    pushIfDiff('변수 할당', formatVarList(b.variables), formatVarList(a.variables));
  }

  // Transfer info (CALLTRANS)
  const bt = b.transfer_info || {};
  const at = a.transfer_info || {};
  pushIfDiff('전환 번호 (DN)', normStr(bt.dn), normStr(at.dn));
  pushIfDiff('오류 전환 (ACD)', normStr(bt.acd), normStr(at.acd));
  pushIfDiff('UUI 코드 (PopData)', normStr(bt.pop_data), normStr(at.pop_data));
  pushIfDiff('전환 방식', normStr(bt.transfer_mode), normStr(at.transfer_mode));
  pushIfDiff('UUI 구분자', normStr(bt.uui_token), normStr(at.uui_token));

  // Scenario / Component Links
  pushIfDiff('연결 시나리오', normStr(b.link_scenario), normStr(a.link_scenario));
  const blc = b.link_component || {};
  const alc = a.link_component || {};
  pushIfDiff(
    '컴포넌트 연결',
    blc.scenario_file || blc.component_index ? `${blc.scenario_file || ''} #${blc.component_index || ''}`.trim() : '',
    alc.scenario_file || alc.component_index ? `${alc.scenario_file || ''} #${alc.component_index || ''}`.trim() : ''
  );

  // Server Comm (SERVERTCPIP)
  const bsc = (b.server_comm || {}) as Record<string, any>;
  const asc = (a.server_comm || {}) as Record<string, any>;
  pushIfDiff('송신 패킷', normStr(bsc.send_packet?.packet_code), normStr(asc.send_packet?.packet_code));
  pushIfDiff('수신 패킷', normStr(bsc.recv_packet?.packet_code), normStr(asc.recv_packet?.packet_code));
  pushIfDiff('통신 타임아웃', normStr(bsc.timeout), normStr(asc.timeout));
  pushIfDiff('수신 길이 타입', normStr(bsc.recv_length_type), normStr(asc.recv_length_type));

  // Mobile / User VXML
  pushIfDiff('보이는ARS 경로', normStr(b.mobile_play?.template_file), normStr(a.mobile_play?.template_file));
  const bms = (b.mobile_server || {}) as Record<string, any>;
  const ams = (a.mobile_server || {}) as Record<string, any>;
  pushIfDiff('모바일 수신 패킷', normStr(bms.recv_packet?.packet_code), normStr(ams.recv_packet?.packet_code));
  pushIfDiff('사용자 VXML', normStr(b.user_vxml), normStr(a.user_vxml));

  // INPUTDTMF / FLOWDTMF / ERR / PLAYVOICE properties
  pushIfDiff(
    '입력 변수',
    normStr(b.properties?.INPUTDTMF?.VarName || b.properties?.FLOWDTMF?.VarName),
    normStr(a.properties?.INPUTDTMF?.VarName || a.properties?.FLOWDTMF?.VarName)
  );
  pushIfDiff('입력 자리수', normStr(b.properties?.INPUTDTMF?.VarLength), normStr(a.properties?.INPUTDTMF?.VarLength));
  pushIfDiff('종료키', normStr(b.properties?.INPUTDTMF?.EndDigits), normStr(a.properties?.INPUTDTMF?.EndDigits));
  pushIfDiff('대기시간(초)', normStr(b.properties?.ERR?.ErrMaxTime), normStr(a.properties?.ERR?.ErrMaxTime));
  pushIfDiff('재시도 횟수', normStr(b.properties?.ERR?.ErrMaxCount), normStr(a.properties?.ERR?.ErrMaxCount));

  const pvKeys: Array<[string, string]> = [
    ['ClearDTMF', '버퍼 초기화'],
    ['BargeinDTMF', '키 끼어들기'],
    ['BargeinSwitch', '스위치 끼어들기'],
    ['Async', '비동기 재생'],
  ];
  for (const [k, label] of pvKeys) {
    const bv = normStr(b.properties?.PLAYVOICE?.[k] || '0');
    const av = normStr(a.properties?.PLAYVOICE?.[k] || '0');
    if (bv !== av) {
      pushIfDiff(label, bv === '1' ? '사용' : '미사용', av === '1' ? '사용' : '미사용');
    }
  }

  // Service code & CTI memory
  pushIfDiff('서비스코드', normStr(b.common?.itemservicecode), normStr(a.common?.itemservicecode));
  pushIfDiff('서비스명', normStr(b.common?.itemservicename), normStr(a.common?.itemservicename));
  if (normStr(b.common?.itemLocationMemory || '0') !== normStr(a.common?.itemLocationMemory || '0')) {
    pushIfDiff(
      '이전 위치 기억',
      b.common?.itemLocationMemory === '1' ? '사용' : '미사용',
      a.common?.itemLocationMemory === '1' ? '사용' : '미사용'
    );
  }

  // Raw XML manual override
  pushIfDiff('Raw XML 직접 수정', normStr(b.raw_xml_override), normStr(a.raw_xml_override));

  return changes;
}

function compareEdgeFields(b: ScenarioEdgeDto, a: ScenarioEdgeDto): FieldChangeItem[] {
  const changes: FieldChangeItem[] = [];
  const pushIfDiff = (field: string, bv: string, av: string) => {
    if (bv !== av) {
      changes.push({ field, before: bv || '(없음)', after: av || '(없음)' });
    }
  };

  if (b.source !== a.source) pushIfDiff('출발 노드', `#${b.source}`, `#${a.source}`);
  if (b.target !== a.target) pushIfDiff('도착 노드', `#${b.target}`, `#${a.target}`);
  if (b.enabled !== a.enabled) pushIfDiff('활성 상태', b.enabled ? '활성' : '비활성', a.enabled ? '활성' : '비활성');
  if (normStr(b.tag_type) !== normStr(a.tag_type)) pushIfDiff('분기 타입', normStr(b.tag_type), normStr(a.tag_type));
  if (normStr(b.tag_value) !== normStr(a.tag_value)) pushIfDiff('분기 값', normStr(b.tag_value), normStr(a.tag_value));
  if (normStr(b.condition_expr) !== normStr(a.condition_expr)) {
    pushIfDiff('조건식', normStr(b.condition_expr), normStr(a.condition_expr));
  }
  if (normStr(b.label || b.text) !== normStr(a.label || a.text)) {
    pushIfDiff('분기 라벨', normStr(b.label || b.text), normStr(a.label || a.text));
  }
  return changes;
}

function edgeSemanticSignature(e: ScenarioEdgeDto): string {
  return `${e.source}->${e.target}|${e.tag_type}|${e.tag_value}|${e.condition_expr}|${e.text}`;
}

export function computeSemanticGraphDiff(
  before: Pick<EditorGraphState, 'nodes' | 'edges'>,
  after: Pick<EditorGraphState, 'nodes' | 'edges'>
): SemanticGraphDiff {
  const nodeStatusByKey: Record<string, DiffStatus> = {};
  const edgeStatusById: Record<string, DiffStatus> = {};
  const nodeDiffs: NodeSemanticDiff[] = [];
  const edgeDiffs: EdgeSemanticDiff[] = [];

  const beforeNodes = new Map(before.nodes.map((n) => [n.key, n]));
  const afterNodes = new Map(after.nodes.map((n) => [n.key, n]));

  let addedNodes = 0;
  let removedNodes = 0;
  let modifiedNodes = 0;

  for (const [key, bn] of beforeNodes.entries()) {
    const an = afterNodes.get(key);
    if (!an) {
      nodeStatusByKey[key] = 'removed';
      removedNodes += 1;
      nodeDiffs.push({
        kind: 'node',
        key,
        status: 'removed',
        title: `[#${key}] ${bn.kind_label}${bn.memo ? ` · ${bn.memo}` : ''}`,
        beforeNode: bn,
        afterNode: null,
        changes: [
          {
            field: '노드 삭제',
            before: `[#${key}] ${bn.kind_label}${bn.memo ? ` (${bn.memo})` : ''}`,
            after: '(삭제됨)',
          },
        ],
      });
    } else {
      const fChanges = compareNodeFields(bn, an);
      if (fChanges.length > 0) {
        nodeStatusByKey[key] = 'modified';
        modifiedNodes += 1;
        nodeDiffs.push({
          kind: 'node',
          key,
          status: 'modified',
          title: `[#${key}] ${an.kind_label}${an.memo ? ` · ${an.memo}` : ''}`,
          beforeNode: bn,
          afterNode: an,
          changes: fChanges,
        });
      } else {
        nodeStatusByKey[key] = 'unchanged';
      }
    }
  }

  for (const [key, an] of afterNodes.entries()) {
    if (!beforeNodes.has(key)) {
      nodeStatusByKey[key] = 'added';
      addedNodes += 1;
      nodeDiffs.push({
        kind: 'node',
        key,
        status: 'added',
        title: `[#${key}] ${an.kind_label}${an.memo ? ` · ${an.memo}` : ''}`,
        beforeNode: null,
        afterNode: an,
        changes: [
          {
            field: '신규 노드 추가',
            before: '(없음)',
            after: `[#${key}] ${an.kind_label}${an.memo ? ` (${an.memo})` : ''}`,
          },
        ],
      });
    }
  }

  // Edges: match by ID first, fallback to semantic signature if IDs were regenerated
  const beforeEdgesById = new Map(before.edges.map((e) => [e.id, e]));
  const afterEdgesById = new Map(after.edges.map((e) => [e.id, e]));
  const matchedAfterIds = new Set<string>();
  const matchedBeforeIds = new Set<string>();

  let addedEdges = 0;
  let removedEdges = 0;
  let modifiedEdges = 0;

  for (const be of before.edges) {
    const ae = afterEdgesById.get(be.id);
    if (ae) {
      matchedBeforeIds.add(be.id);
      matchedAfterIds.add(ae.id);
      const fChanges = compareEdgeFields(be, ae);
      if (fChanges.length > 0) {
        edgeStatusById[be.id] = 'modified';
        edgeStatusById[ae.id] = 'modified';
        modifiedEdges += 1;
        edgeDiffs.push({
          kind: 'edge',
          id: ae.id,
          status: 'modified',
          title: `#${ae.source} → #${ae.target} (${ae.label || ae.text || '연결'})`,
          beforeEdge: be,
          afterEdge: ae,
          changes: fChanges,
        });
      } else {
        edgeStatusById[be.id] = 'unchanged';
      }
    }
  }

  // Fallback signature matching for edges whose IDs changed without semantic change
  const unmatchedBefore = before.edges.filter((e) => !matchedBeforeIds.has(e.id));
  const unmatchedAfter = after.edges.filter((e) => !matchedAfterIds.has(e.id));
  const afterBySig = new Map<string, ScenarioEdgeDto[]>();
  for (const ae of unmatchedAfter) {
    const sig = edgeSemanticSignature(ae);
    afterBySig.set(sig, [...(afterBySig.get(sig) || []), ae]);
  }

  for (const be of unmatchedBefore) {
    const sig = edgeSemanticSignature(be);
    const pool = afterBySig.get(sig);
    if (pool && pool.length > 0) {
      const ae = pool.shift()!;
      matchedBeforeIds.add(be.id);
      matchedAfterIds.add(ae.id);
      const fChanges = compareEdgeFields(be, ae);
      if (fChanges.length > 0) {
        edgeStatusById[be.id] = 'modified';
        edgeStatusById[ae.id] = 'modified';
        modifiedEdges += 1;
        edgeDiffs.push({
          kind: 'edge',
          id: ae.id,
          status: 'modified',
          title: `#${ae.source} → #${ae.target} (${ae.label || ae.text || '연결'})`,
          beforeEdge: be,
          afterEdge: ae,
          changes: fChanges,
        });
      } else {
        edgeStatusById[be.id] = 'unchanged';
        edgeStatusById[ae.id] = 'unchanged';
      }
    }
  }

  for (const be of before.edges) {
    if (matchedBeforeIds.has(be.id)) continue;
    edgeStatusById[be.id] = 'removed';
    removedEdges += 1;
    edgeDiffs.push({
      kind: 'edge',
      id: be.id,
      status: 'removed',
      title: `#${be.source} → #${be.target} (${be.label || be.text || '연결'})`,
      beforeEdge: be,
      afterEdge: null,
      changes: [
        {
          field: '연결 삭제',
          before: `#${be.source} → #${be.target} (${be.label || be.text || '다음'})`,
          after: '(삭제됨)',
        },
      ],
    });
  }

  for (const ae of after.edges) {
    if (matchedAfterIds.has(ae.id)) continue;
    edgeStatusById[ae.id] = 'added';
    addedEdges += 1;
    edgeDiffs.push({
      kind: 'edge',
      id: ae.id,
      status: 'added',
      title: `#${ae.source} → #${ae.target} (${ae.label || ae.text || '연결'})`,
      beforeEdge: null,
      afterEdge: ae,
      changes: [
        {
          field: '신규 연결 추가',
          before: '(없음)',
          after: `#${ae.source} → #${ae.target} (${ae.label || ae.text || '다음'})`,
        },
      ],
    });
  }

  const allChanges: SemanticChangeEntry[] = [...nodeDiffs, ...edgeDiffs];
  const totalChanges = addedNodes + removedNodes + modifiedNodes + addedEdges + removedEdges + modifiedEdges;

  return {
    nodeStatusByKey,
    edgeStatusById,
    nodeDiffs,
    edgeDiffs,
    allChanges,
    summary: {
      addedNodes,
      removedNodes,
      modifiedNodes,
      addedEdges,
      removedEdges,
      modifiedEdges,
      totalChanges,
    },
    hasSemanticChanges: totalChanges > 0,
  };
}
