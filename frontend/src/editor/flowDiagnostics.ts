/**
 * Non-intrusive Real-Time Flow Diagnostics Engine for WISE IVR Studio.
 *
 * Key Design Rule (User Preference):
 * - Operators often disconnect nodes temporarily to keep them on the canvas for future reuse.
 * - Therefore, intentionally disconnected / unreachable (standby) nodes are STRICTLY EXCLUDED
 *   from error/warning checks and NEVER block editing, dragging, or saving.
 * - Diagnostics only evaluate the ACTIVE (reachable from START) call flow.
 */
import { ScenarioEdgeDto, ScenarioNodeDto } from '../types/studio';

export type DiagnosticSeverity = 'error' | 'warn' | 'caution';

export type DiagnosticCode =
  | 'MISSING_LINK_TARGET'
  | 'EMPTY_VOICE_NODE'
  | 'EMPTY_TRANSFER_TARGET'
  | 'EMPTY_LINK_SCENARIO'
  | 'DUPLICATE_BRANCH'
  | 'OVERLAPPING_TIME_BRANCH'
  | 'MISSING_HOLIDAY_BRANCH'
  | 'MISSING_DEFINE_BRANCH'
  | 'DEAD_END_NODE';

export interface FlowDiagnosticItem {
  id: string;
  code: DiagnosticCode;
  severity: DiagnosticSeverity;
  nodeKey: string | null;
  edgeId?: string | null;
  title: string;
  detail: string;
}

export interface FlowDiagnosticsResult {
  items: FlowDiagnosticItem[];
  errorCount: number;
  warnCount: number;
  cautionCount: number;
  /** Number of intentionally disconnected (standby/orphan) nodes excluded from diagnostics */
  standbyCount: number;
  /** Map of nodeKey -> severe/warn messages ONLY (excludes gentle 'caution' dead-ends so node cards stay calm!) */
  cardWarningsByNode: Record<string, string[]>;
}

const TERMINAL_KINDS = new Set([5, 6, 10, 14, 40]);

/**
 * Parse 8-digit HHMMHHMM range into minute intervals [startMin, endMin) (supports overnight wrap).
 * Matches WISE IVR semantics:
 *  - Adjacent intervals like 0900-1200 and 1200-1300 do NOT overlap.
 *  - Intervals ending in :59 (e.g. 0900-1759) include that final minute.
 */
export function parseTimeIntervals(tagValue: string): Array<[number, number]> | null {
  const digits = tagValue.replace(/\D/g, '');
  if (digits.length !== 8) return null;
  const sh = Number(digits.slice(0, 2));
  const sm = Number(digits.slice(2, 4));
  const eh = Number(digits.slice(4, 6));
  const em = Number(digits.slice(6, 8));
  if (sh > 24 || sm > 59 || eh > 24 || em > 59) return null;
  const startMin = sh * 60 + sm;
  const endRaw = eh * 60 + em;
  const endMin = em === 59 ? endRaw + 1 : endRaw;
  if (startMin === endMin) return null;
  if (startMin < endMin) {
    return [[startMin, endMin]];
  }
  // Overnight wrap (e.g. 2200-0600)
  return [
    [startMin, 24 * 60],
    [0, endMin],
  ];
}

function intervalsOverlap(a: Array<[number, number]>, b: Array<[number, number]>): boolean {
  for (const [as, ae] of a) {
    for (const [bs, be] of b) {
      if (as < be && bs < ae) return true;
    }
  }
  return false;
}

function formatHHMMRange(tagValue: string): string {
  const d = tagValue.replace(/\D/g, '');
  return d.length === 8 ? `${d.slice(0, 2)}:${d.slice(2, 4)}~${d.slice(4, 6)}:${d.slice(6, 8)}` : tagValue;
}

export function analyzeFlowDiagnostics(
  nodes: ScenarioNodeDto[],
  edges: ScenarioEdgeDto[],
  startKey: string | null
): FlowDiagnosticsResult {
  const nodeByKey = new Map<string, ScenarioNodeDto>();
  for (const n of nodes) nodeByKey.set(n.key, n);

  const enabledOutBySource = new Map<string, ScenarioEdgeDto[]>();
  for (const e of edges) {
    if (!e.enabled) continue;
    const arr = enabledOutBySource.get(e.source) || [];
    arr.push(e);
    enabledOutBySource.set(e.source, arr);
  }

  // BFS reachability from START over enabled edges
  const resolvedStart =
    startKey && nodeByKey.has(startKey) ? startKey : nodes.find((n) => n.tablekind === 0)?.key || null;
  const reachable = new Set<string>();
  if (resolvedStart) {
    const q: string[] = [resolvedStart];
    reachable.add(resolvedStart);
    while (q.length > 0) {
      const cur = q.shift()!;
      for (const e of enabledOutBySource.get(cur) || []) {
        if (nodeByKey.has(e.target) && !reachable.has(e.target)) {
          reachable.add(e.target);
          q.push(e.target);
        }
      }
    }
  }

  let standbyCount = 0;
  const items: FlowDiagnosticItem[] = [];
  const cardWarningsByNode: Record<string, string[]> = {};

  const pushItem = (item: Omit<FlowDiagnosticItem, 'id'>, showOnCard = false) => {
    const id = `${item.code}:${item.nodeKey || ''}:${item.edgeId || ''}:${items.length}`;
    items.push({ ...item, id });
    if (showOnCard && item.nodeKey) {
      cardWarningsByNode[item.nodeKey] = [...(cardWarningsByNode[item.nodeKey] || []), `${item.title} · ${item.detail}`];
    }
  };

  for (const n of nodes) {
    if (n.is_memo || n.tablekind === 40) continue;

    // Exclude intentionally disconnected standby nodes completely!
    if (resolvedStart && !reachable.has(n.key)) {
      standbyCount += 1;
      continue;
    }

    const outEdges = enabledOutBySource.get(n.key) || [];

    // 1. Broken edge target from active node
    for (const e of outEdges) {
      if (!nodeByKey.has(e.target)) {
        pushItem(
          {
            code: 'MISSING_LINK_TARGET',
            severity: 'error',
            nodeKey: n.key,
            edgeId: e.id,
            title: `[#${n.key}] 끊어진 연결 대상`,
            detail: `대상 노드 #${e.target}이(가) 존재하지 않습니다.`,
          },
          true
        );
      }
    }

    // 2. Empty voice on active PLAYVOICE (1) / FLOWDTMF (2) / INPUTDTMF (3)
    if (n.tablekind === 1 || n.tablekind === 2 || n.tablekind === 3) {
      const selectVoices = n.voices.filter((v) => v.source_field === 'SelectVoice');
      if (selectVoices.length === 0) {
        pushItem(
          {
            code: 'EMPTY_VOICE_NODE',
            severity: 'warn',
            nodeKey: n.key,
            title: `[#${n.key}] ${n.kind_label} 음성 미지정`,
            detail: '설정된 음성 파일(SelectVoice)이 없습니다.',
          },
          true
        );
      }
    }

    // 3. Empty RSI / DN on active CALLTRANS (6)
    if (n.tablekind === 6) {
      const dn = (n.transfer_info?.dn || '').trim();
      const acd = (n.transfer_info?.acd || '').trim();
      if (!dn && !acd) {
        pushItem(
          {
            code: 'EMPTY_TRANSFER_TARGET',
            severity: 'error',
            nodeKey: n.key,
            title: `[#${n.key}] 콜전환 번호 누락`,
            detail: '전환번호(DN/RSI) 또는 ACD가 비어 있습니다.',
          },
          true
        );
      }
    }

    // 4. Empty link scenario on active LINKSCENARIO (10)
    if (n.tablekind === 10 && !(n.link_scenario || '').trim()) {
      pushItem(
        {
          code: 'EMPTY_LINK_SCENARIO',
          severity: 'warn',
          nodeKey: n.key,
          title: `[#${n.key}] 연결 시나리오 미지정`,
          detail: '이동할 대상 .vxml 파일이 비어 있습니다.',
        },
        true
      );
    }

    // 5. Holiday / Define symmetry check on active FLOWDAY (8)
    if (n.tablekind === 8) {
      const days = new Set(
        outEdges.filter((e) => e.tag_type === 'A').map((e) => e.tag_value.trim().toLowerCase())
      );
      if (days.has('define') && !days.has('holiday')) {
        pushItem(
          {
            code: 'MISSING_HOLIDAY_BRANCH',
            severity: 'warn',
            nodeKey: n.key,
            title: `[#${n.key}] 공휴일(holiday) 분기 누락`,
            detail: '지정휴일(define)만 연결되어 있고 공휴일(holiday) 분기가 없습니다.',
          },
          true
        );
      } else if (days.has('holiday') && !days.has('define')) {
        pushItem(
          {
            code: 'MISSING_DEFINE_BRANCH',
            severity: 'warn',
            nodeKey: n.key,
            title: `[#${n.key}] 지정휴일(define) 분기 누락`,
            detail: '공휴일(holiday)만 연결되어 있고 지정휴일(define) 분기가 없습니다.',
          },
          true
        );
      }
    }

    // 6. Duplicate branch keys (DTMF / Day / DNIS / Time exact dup / double else)
    const seenBranch = new Map<string, ScenarioEdgeDto>();
    const reportedDup = new Set<string>();
    for (const e of outEdges) {
      if (e.tag_type === 'N') continue;
      let bKey: string | null = null;
      let bLabel = '';
      if (e.tag_type === 'D') {
        const v = e.tag_value.trim().toUpperCase();
        bKey = `D:${v}`;
        bLabel = v ? `DTMF '${v}'` : 'DTMF 이외(else)';
      } else if (e.tag_type === 'A') {
        const v = e.tag_value.trim().toLowerCase();
        bKey = `A:${v}`;
        bLabel = v ? `요일 '${v}'` : '요일 이외(else)';
      } else if (e.tag_type === 'S') {
        const v = e.tag_value.trim();
        bKey = `S:${v}`;
        bLabel = v ? `DNIS '${v}'` : 'DNIS 이외(else)';
      } else if (e.tag_type === 'T') {
        const v = e.tag_value.replace(/\D/g, '');
        bKey = `T:${v}`;
        bLabel = v ? `시간 ${formatHHMMRange(v)}` : '시간 이외(else)';
      } else if (e.tag_type === 'C' && !e.condition_expr.trim()) {
        bKey = 'C:else';
        bLabel = '조건 이외(else)';
      }
      if (bKey) {
        const prev = seenBranch.get(bKey);
        if (prev && !reportedDup.has(bKey)) {
          reportedDup.add(bKey);
          pushItem(
            {
              code: 'DUPLICATE_BRANCH',
              severity: 'error',
              nodeKey: n.key,
              edgeId: e.id,
              title: `[#${n.key}] 중복 분기 (${bLabel})`,
              detail: `#${prev.target}과 #${e.target}으로 동일한 분기가 중복 연결되어 있습니다.`,
            },
            true
          );
        } else {
          seenBranch.set(bKey, e);
        }
      }
    }

    // 7. Overlapping time ranges on active FLOWTIME (9)
    if (n.tablekind === 9) {
      const timeEdges = outEdges
        .filter((e) => e.tag_type === 'T' && e.tag_value.replace(/\D/g, '').length === 8)
        .map((e) => ({ edge: e, intervals: parseTimeIntervals(e.tag_value) }))
        .filter((x): x is { edge: ScenarioEdgeDto; intervals: Array<[number, number]> } => Boolean(x.intervals));

      const reportedPairs = new Set<string>();
      for (let i = 0; i < timeEdges.length; i++) {
        for (let j = i + 1; j < timeEdges.length; j++) {
          const a = timeEdges[i];
          const b = timeEdges[j];
          // Skip exact duplicates already reported by DUPLICATE_BRANCH
          if (a.edge.tag_value.replace(/\D/g, '') === b.edge.tag_value.replace(/\D/g, '')) continue;
          if (intervalsOverlap(a.intervals, b.intervals)) {
            const pk = `${a.edge.id}:${b.edge.id}`;
            if (!reportedPairs.has(pk)) {
              reportedPairs.add(pk);
              pushItem(
                {
                  code: 'OVERLAPPING_TIME_BRANCH',
                  severity: 'warn',
                  nodeKey: n.key,
                  edgeId: b.edge.id,
                  title: `[#${n.key}] 시간대 분기 겹침`,
                  detail: `${formatHHMMRange(a.edge.tag_value)} ↔ ${formatHHMMRange(b.edge.tag_value)} 구간이 중복됩니다.`,
                },
                true
              );
            }
          }
        }
      }
    }

    // 8. Gentle caution: reachable non-terminal node with 0 outgoing edges (never flagged on card border!)
    if (!TERMINAL_KINDS.has(n.tablekind) && outEdges.length === 0) {
      pushItem(
        {
          code: 'DEAD_END_NODE',
          severity: 'caution',
          nodeKey: n.key,
          title: `[#${n.key}] ${n.kind_label} 출력 미연결`,
          detail: '활성 흐름이지만 다음 노드로 이어지는 연결선이 없습니다.',
        },
        false
      );
    }
  }

  // Sort by severity: error -> warn -> caution
  const order: Record<DiagnosticSeverity, number> = { error: 0, warn: 1, caution: 2 };
  items.sort((a, b) => order[a.severity] - order[b.severity]);

  return {
    items,
    errorCount: items.filter((i) => i.severity === 'error').length,
    warnCount: items.filter((i) => i.severity === 'warn').length,
    cautionCount: items.filter((i) => i.severity === 'caution').length,
    standbyCount,
    cardWarningsByNode,
  };
}
