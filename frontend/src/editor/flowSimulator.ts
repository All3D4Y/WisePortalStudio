/**
 * WISE IVR Call Flow Dry-Run Simulator Engine.
 *
 * Traces the exact execution path from START4 through:
 * - FLOWDAY (8): auto-checks real Oracle MASTER_HOLIDAY (1=holiday, 2=define) + weekday/weekend, OR manual override
 * - FLOWTIME (9): exact HHMM range evaluation (matching WISE VXML semantics, including overnight wrap)
 * - FLOWDNIS (4): DNIS exact match or else
 * - FLOWDTMF (2) / INPUTDTMF (3): consumes pre-entered DTMF sequence OR pauses for interactive keypad click
 * - FLOWCONDITION (11) / SERVERTCPIP (13) / INPUTVARIABLE (15) / SERVERMOBILE (46): auto-follows single path OR pauses for branch click
 * - PLAYVOICE (1) / CALLEND (5) / CALLTRANS (6) / LINKSCENARIO (10): collects all playable SelectVoice prompts in exact playback order!
 */
import {
  HolidayMatrixResponse,
  ScenarioEdgeDto,
  ScenarioNodeDto,
  VoiceRefDto,
} from '../types/studio';
import { parseTimeIntervals } from './flowDiagnostics';

export type SimHolidayMode = 'auto' | 'normal' | 'saturday' | 'sunday' | 'holiday' | 'define';

export interface SimConfig {
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  holidayMode: SimHolidayMode;
  dnis: string;
  dtmfSequence: string; // e.g. "1,2" or "12"
  /** Map of `${stepIndex}:${nodeKey}` -> edgeId for interactive branch picks */
  manualDecisions: Record<string, string>;
}

export interface ResolvedDayInfo {
  token: 'normal' | 'saturday' | 'sunday' | 'holiday' | 'define';
  label: string;
  oracleDesc?: string;
  source: 'manual' | 'oracle' | 'calendar';
}

export interface SimChoiceOption {
  edge: ScenarioEdgeDto;
  label: string;
  keyHint: string;
  targetSummary: string;
}

export interface SimStep {
  stepIndex: number;
  decisionKey: string;
  node: ScenarioNodeDto;
  edgeTaken: ScenarioEdgeDto | null;
  reason: string;
  voices: VoiceRefDto[];
  status: 'ok' | 'waiting_input' | 'ended' | 'transfer' | 'link_scenario' | 'dead_end' | 'loop';
  availableChoices?: SimChoiceOption[];
}

export interface SimTraceResult {
  dayInfo: ResolvedDayInfo;
  steps: SimStep[];
  visitedNodeStepMap: Record<string, number>;
  traversedEdgeIds: string[];
  allPlayableVoices: Array<{ stepIndex: number; nodeKey: string; nodeLabel: string; voice: VoiceRefDto }>;
  finalStatus: SimStep['status'] | 'no_start';
  finalSummary: string;
}

const DAY_LABELS: Record<ResolvedDayInfo['token'], string> = {
  normal: '평일 (normal)',
  saturday: '토요일 (saturday)',
  sunday: '일요일 (sunday)',
  holiday: '공휴일 (holiday)',
  define: '지정휴일 (define)',
};

export function resolveDayInfo(
  dateStr: string,
  holidayMode: SimHolidayMode,
  siteCode: number,
  holidayMatrix: HolidayMatrixResponse | null
): ResolvedDayInfo {
  if (holidayMode !== 'auto') {
    return { token: holidayMode, label: DAY_LABELS[holidayMode], source: 'manual' };
  }

  const digits = dateStr.replace(/\D/g, '');
  if (digits.length === 8 && holidayMatrix?.oracle_connected) {
    const row = holidayMatrix.dates.find((d) => d.date.replace(/\D/g, '') === digits);
    const cell = row?.cells?.[String(siteCode)];
    if (cell) {
      if (cell.holiday_type === '2') {
        return {
          token: 'define',
          label: `지정휴일${cell.desc ? ` · ${cell.desc}` : ''}`,
          oracleDesc: cell.desc,
          source: 'oracle',
        };
      }
      return {
        token: 'holiday',
        label: `공휴일${cell.desc ? ` · ${cell.desc}` : ''}`,
        oracleDesc: cell.desc,
        source: 'oracle',
      };
    }
  }

  // Fallback to calendar weekday
  const parts = dateStr.split('-').map(Number);
  if (parts.length === 3 && !parts.some(Number.isNaN)) {
    const dt = new Date(parts[0], parts[1] - 1, parts[2]);
    const dow = dt.getDay();
    if (dow === 6) return { token: 'saturday', label: DAY_LABELS.saturday, source: 'calendar' };
    if (dow === 0) return { token: 'sunday', label: DAY_LABELS.sunday, source: 'calendar' };
  }
  return { token: 'normal', label: DAY_LABELS.normal, source: 'calendar' };
}

function parseDtmfQueue(seq: string): string[] {
  const trimmed = seq.trim();
  if (!trimmed) return [];
  if (trimmed.includes(',') || trimmed.includes(' ')) {
    return trimmed
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  // Support keywords like OVER / TIME or single-char digits like "123"
  const upper = trimmed.toUpperCase();
  if (upper === 'OVER' || upper === 'TIME') return [upper];
  return trimmed.split('').filter((c) => c.trim().length > 0);
}

function timeMatchesRange(hhmmMinutes: number, tagValue: string): boolean {
  const intervals = parseTimeIntervals(tagValue);
  if (!intervals) return false;
  return intervals.some(([s, e]) => hhmmMinutes >= s && hhmmMinutes < e);
}

function extractPlayableVoices(node: ScenarioNodeDto): VoiceRefDto[] {
  return node.voices.filter(
    (v) => v.source_field === 'SelectVoice' && v.kind.toLowerCase() === 'file' && Boolean(v.file_path)
  );
}

function summarizeTarget(nodeByKey: Map<string, ScenarioNodeDto>, targetKey: string): string {
  const n = nodeByKey.get(targetKey);
  if (!n) return `#${targetKey}`;
  const hint = n.memo ? ` · ${n.memo.slice(0, 14)}` : '';
  return `[#${n.key}] ${n.kind_label}${hint}`;
}

export function extractScenarioDnisCandidates(edges: ScenarioEdgeDto[]): string[] {
  const set = new Set<string>();
  for (const e of edges) {
    if (e.enabled && e.tag_type === 'S' && e.tag_value.trim()) {
      set.add(e.tag_value.trim());
    }
  }
  return Array.from(set).sort();
}

export function runFlowSimulation(
  nodes: ScenarioNodeDto[],
  edges: ScenarioEdgeDto[],
  startKey: string | null,
  siteCode: number,
  config: SimConfig,
  holidayMatrix: HolidayMatrixResponse | null
): SimTraceResult {
  const dayInfo = resolveDayInfo(config.date, config.holidayMode, siteCode, holidayMatrix);
  const nodeByKey = new Map<string, ScenarioNodeDto>();
  for (const n of nodes) nodeByKey.set(n.key, n);

  const outBySource = new Map<string, ScenarioEdgeDto[]>();
  for (const e of edges) {
    if (!e.enabled) continue;
    const arr = outBySource.get(e.source) || [];
    arr.push(e);
    outBySource.set(e.source, arr);
  }

  const resolvedStart =
    startKey && nodeByKey.has(startKey) ? startKey : nodes.find((n) => n.tablekind === 0)?.key || null;

  if (!resolvedStart) {
    return {
      dayInfo,
      steps: [],
      visitedNodeStepMap: {},
      traversedEdgeIds: [],
      allPlayableVoices: [],
      finalStatus: 'no_start',
      finalSummary: '시작(START4) 노드를 찾을 수 없습니다.',
    };
  }

  const [hhStr, mmStr] = (config.time || '10:00').split(':');
  const nowMinutes = (Number(hhStr) || 0) * 60 + (Number(mmStr) || 0);
  const dtmfQueue = parseDtmfQueue(config.dtmfSequence);
  let dtmfCursor = 0;

  const steps: SimStep[] = [];
  const visitedNodeStepMap: Record<string, number> = {};
  const traversedEdgeIds: string[] = [];
  const allPlayableVoices: SimTraceResult['allPlayableVoices'] = [];
  const visitCounts = new Map<string, number>();

  let currentKey: string | null = resolvedStart;
  const MAX_STEPS = 50;

  for (let stepIdx = 1; stepIdx <= MAX_STEPS && currentKey; stepIdx++) {
    const node = nodeByKey.get(currentKey);
    if (!node) break;

    const decisionKey = `${stepIdx}:${node.key}`;
    const voices = extractPlayableVoices(node);
    if (visitedNodeStepMap[node.key] === undefined) {
      visitedNodeStepMap[node.key] = stepIdx;
    }
    for (const v of voices) {
      allPlayableVoices.push({
        stepIndex: stepIdx,
        nodeKey: node.key,
        nodeLabel: node.memo || node.kind_label,
        voice: v,
      });
    }

    const visits = (visitCounts.get(node.key) || 0) + 1;
    visitCounts.set(node.key, visits);
    if (visits > 4) {
      steps.push({
        stepIndex: stepIdx,
        decisionKey,
        node,
        edgeTaken: null,
        reason: '반복 루프가 감지되어 시뮬레이션을 중단했습니다.',
        voices,
        status: 'loop',
      });
      break;
    }

    const outEdges = outBySource.get(node.key) || [];

    // Terminal kinds
    if (node.tablekind === 5) {
      steps.push({
        stepIndex: stepIdx,
        decisionKey,
        node,
        edgeTaken: null,
        reason: '안내 후 통화 종료 (CALLEND)',
        voices,
        status: 'ended',
      });
      break;
    }
    if (node.tablekind === 6) {
      const targetDn = node.transfer_info?.dn || node.transfer_info?.acd || '미지정';
      const uui = node.transfer_info?.pop_data ? ` · UUI ${node.transfer_info.pop_data}` : '';
      steps.push({
        stepIndex: stepIdx,
        decisionKey,
        node,
        edgeTaken: null,
        reason: `상담사/RSI 호전환 → ${targetDn}${uui}`,
        voices,
        status: 'transfer',
      });
      break;
    }
    if (node.tablekind === 10) {
      steps.push({
        stepIndex: stepIdx,
        decisionKey,
        node,
        edgeTaken: null,
        reason: `시나리오 이동 → ${node.link_scenario || '(미지정)'}`,
        voices,
        status: 'link_scenario',
      });
      break;
    }

    if (outEdges.length === 0) {
      steps.push({
        stepIndex: stepIdx,
        decisionKey,
        node,
        edgeTaken: null,
        reason: '다음으로 연결된 선이 없습니다.',
        voices,
        status: 'dead_end',
      });
      break;
    }

    // Check explicit manual decision first (for interactive steps)
    const manualEdgeId = config.manualDecisions[decisionKey];
    if (manualEdgeId) {
      const picked = outEdges.find((e) => e.id === manualEdgeId);
      if (picked) {
        steps.push({
          stepIndex: stepIdx,
          decisionKey,
          node,
          edgeTaken: picked,
          reason: `직접 선택 → ${picked.label || '다음'}`,
          voices,
          status: 'ok',
        });
        traversedEdgeIds.push(picked.id);
        currentKey = picked.target;
        continue;
      }
    }

    // 1. FLOWDAY (8)
    if (node.tablekind === 8) {
      const dayEdges = outEdges.filter((e) => e.tag_type === 'A');
      const exact = dayEdges.find((e) => e.tag_value.trim().toLowerCase() === dayInfo.token);
      const elseEdge = dayEdges.find((e) => !e.tag_value.trim()) || outEdges.find((e) => e.tag_type === 'N');
      const chosen = exact || elseEdge || null;
      if (!chosen) {
        steps.push({
          stepIndex: stepIdx,
          decisionKey,
          node,
          edgeTaken: null,
          reason: `요일 '${dayInfo.label}'에 일치하는 분기 및 이외(else)가 없습니다.`,
          voices,
          status: 'dead_end',
        });
        break;
      }
      steps.push({
        stepIndex: stepIdx,
        decisionKey,
        node,
        edgeTaken: chosen,
        reason: exact ? `요일 일치: ${dayInfo.label}` : `${dayInfo.label} → 일치 분기 없어 이외(else) 이동`,
        voices,
        status: 'ok',
      });
      traversedEdgeIds.push(chosen.id);
      currentKey = chosen.target;
      continue;
    }

    // 2. FLOWTIME (9)
    if (node.tablekind === 9) {
      const timeEdges = outEdges.filter((e) => e.tag_type === 'T');
      const matched = timeEdges.find((e) => e.tag_value.trim() && timeMatchesRange(nowMinutes, e.tag_value));
      const elseEdge = timeEdges.find((e) => !e.tag_value.trim()) || outEdges.find((e) => e.tag_type === 'N');
      const chosen = matched || elseEdge || null;
      if (!chosen) {
        steps.push({
          stepIndex: stepIdx,
          decisionKey,
          node,
          edgeTaken: null,
          reason: `시각 ${config.time}에 일치하는 시간대 및 이외(else)가 없습니다.`,
          voices,
          status: 'dead_end',
        });
        break;
      }
      steps.push({
        stepIndex: stepIdx,
        decisionKey,
        node,
        edgeTaken: chosen,
        reason: matched
          ? `시각 ${config.time} → ${chosen.label} 일치`
          : `시각 ${config.time} → 일치 구간 없어 이외(else) 이동`,
        voices,
        status: 'ok',
      });
      traversedEdgeIds.push(chosen.id);
      currentKey = chosen.target;
      continue;
    }

    // 3. FLOWDNIS (4)
    if (node.tablekind === 4) {
      const dnisEdges = outEdges.filter((e) => e.tag_type === 'S');
      const queryDnis = config.dnis.trim();
      const matched = queryDnis ? dnisEdges.find((e) => e.tag_value.trim() === queryDnis) : undefined;
      const elseEdge = dnisEdges.find((e) => !e.tag_value.trim()) || outEdges.find((e) => e.tag_type === 'N');
      const chosen = matched || elseEdge || null;
      if (!chosen) {
        steps.push({
          stepIndex: stepIdx,
          decisionKey,
          node,
          edgeTaken: null,
          reason: `DNIS '${queryDnis || '(미입력)'}' 일치 분기 없음`,
          voices,
          status: 'dead_end',
        });
        break;
      }
      steps.push({
        stepIndex: stepIdx,
        decisionKey,
        node,
        edgeTaken: chosen,
        reason: matched
          ? `DNIS '${queryDnis}' 일치`
          : `DNIS '${queryDnis || '미입력'}' → 이외(else) 이동`,
        voices,
        status: 'ok',
      });
      traversedEdgeIds.push(chosen.id);
      currentKey = chosen.target;
      continue;
    }

    // 4. FLOWDTMF (2) / INPUTDTMF (3)
    if (node.tablekind === 2 || node.tablekind === 3) {
      if (outEdges.length === 1) {
        const only = outEdges[0];
        steps.push({
          stepIndex: stepIdx,
          decisionKey,
          node,
          edgeTaken: only,
          reason: `단일 경로 자동 진행 (${only.label || '다음'})`,
          voices,
          status: 'ok',
        });
        traversedEdgeIds.push(only.id);
        currentKey = only.target;
        continue;
      }

      if (dtmfCursor < dtmfQueue.length) {
        const digit = dtmfQueue[dtmfCursor++];
        const dEdges = outEdges.filter((e) => e.tag_type === 'D');
        const exact =
          node.tablekind === 3 && digit.toUpperCase() !== 'OVER' && digit.toUpperCase() !== 'TIME'
            ? dEdges.find((e) => !e.tag_value.trim()) || outEdges[0]
            : dEdges.find((e) => e.tag_value.trim().toUpperCase() === digit.toUpperCase());
        const fallback = dEdges.find((e) => !e.tag_value.trim());
        const chosen = exact || fallback || null;
        if (chosen) {
          steps.push({
            stepIndex: stepIdx,
            decisionKey,
            node,
            edgeTaken: chosen,
            reason: exact ? `DTMF 입력 '${digit}' → ${chosen.label}` : `DTMF '${digit}' → 이외(else) 이동`,
            voices,
            status: 'ok',
          });
          traversedEdgeIds.push(chosen.id);
          currentKey = chosen.target;
          continue;
        }
      }

      // Pause and offer interactive keypad choices!
      const choices: SimChoiceOption[] = outEdges.map((e) => ({
        edge: e,
        label: e.label || (e.tag_value ? `DTMF ${e.tag_value}` : '입력완료/이외'),
        keyHint: e.tag_value || 'else',
        targetSummary: summarizeTarget(nodeByKey, e.target),
      }));
      steps.push({
        stepIndex: stepIdx,
        decisionKey,
        node,
        edgeTaken: null,
        reason: 'DTMF 키를 눌러 다음 경로를 선택하세요.',
        voices,
        status: 'waiting_input',
        availableChoices: choices,
      });
      break;
    }

    // 5. Multi-branch Condition / Server / Variable / Mobile Receive nodes
    if (outEdges.length > 1) {
      const choices: SimChoiceOption[] = outEdges.map((e, idx) => ({
        edge: e,
        label: e.label || e.condition_expr || `분기 ${idx + 1}`,
        keyHint: e.condition_expr ? `조건${idx + 1}` : 'else',
        targetSummary: summarizeTarget(nodeByKey, e.target),
      }));
      steps.push({
        stepIndex: stepIdx,
        decisionKey,
        node,
        edgeTaken: null,
        reason: '런타임 조건 분기입니다. 테스트할 분기를 클릭하세요.',
        voices,
        status: 'waiting_input',
        availableChoices: choices,
      });
      break;
    }

    // 6. Standard single outgoing edge
    const nextEdge = outEdges[0];
    steps.push({
      stepIndex: stepIdx,
      decisionKey,
      node,
      edgeTaken: nextEdge,
      reason: nextEdge.label && nextEdge.label !== '다음' ? nextEdge.label : '다음 노드로 진행',
      voices,
      status: 'ok',
    });
    traversedEdgeIds.push(nextEdge.id);
    currentKey = nextEdge.target;
  }

  const last = steps[steps.length - 1];
  const finalStatus = last ? last.status : 'no_start';
  const finalSummary = last ? last.reason : '시뮬레이션 결과 없음';

  return {
    dayInfo,
    steps,
    visitedNodeStepMap,
    traversedEdgeIds,
    allPlayableVoices,
    finalStatus,
    finalSummary,
  };
}
