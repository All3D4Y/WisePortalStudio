import {
  AuditLogDto,
  BackupSnapshotItem,
  CenterHolidayProfileDto,
  DeployConfigDto,
  DeployHistoryDto,
  GenesysCleanupConfigDto,
  GenesysCleanupExecuteResponse,
  GenesysHolidayMatrixResponse,
  GenesysPreflightResponse,
  GenesysProfilesResponse,
  GenesysStatDayDeleteResponse,
  GenesysStatDayDetailDto,
  GenesysStatDayListResponse,
  GenesysSyncExecuteResponse,
  HolidayMatrixResponse,
  HolidayPreflightResponse,
  MasterTableResponse,
  NodeTemplateDto,
  PreviewCompileResponse,
  ScanProgressDto,
  ScanReportDto,
  ScenarioDetailDto,
  ScenarioEdgeDto,
  ScenarioGroupMeta,
  ScenarioNodeDto,
  ScenarioPreflightResponse,
  ScenarioPresetDto,
  ScenarioTreeResponse,
  ServerCompareResponse,
  SystemStatusDto,
  TtsClipDto,
  TtsStatusDto,
  TtsSynthesizeResponse,
  TtsVoiceItemDto,
  UserDto,
  VoiceCatalogItem,
  VoiceCatalogResponse,
  VoiceFolderItem,
  VoicePreflightResponse,
} from '../types/studio';

const ACCESS_KEY = `wise_ivr_access:${window.location.origin}`;
const REFRESH_KEY = `wise_ivr_refresh:${window.location.origin}`;

export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS_KEY);
}

export function hasRefreshToken(): boolean {
  return Boolean(localStorage.getItem(REFRESH_KEY));
}

export function setTokens(access: string, refresh: string) {
  localStorage.setItem(ACCESS_KEY, access);
  localStorage.setItem(REFRESH_KEY, refresh);
}

export function clearTokens() {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
}

export function buildVoiceStreamUrl(filePath: string, forceRefresh = false, cacheBust?: string): string {
  const token = getAccessToken() || '';
  const qs = new URLSearchParams({
    path: filePath,
    token,
    ...(forceRefresh ? { force_refresh: 'true' } : {}),
    ...(cacheBust ? { _v: cacheBust } : {}),
  });
  return `/api/voices/stream?${qs.toString()}`;
}

export function buildTtsAudioUrl(
  cacheKey: string,
  fmt: 'ivr' | 'orig' | 'vce' = 'ivr',
  download = false,
  cacheBust?: string
): string {
  const token = getAccessToken() || '';
  const qs = new URLSearchParams({
    fmt,
    token,
    ...(download ? { download: 'true' } : {}),
    ...(cacheBust ? { _v: cacheBust } : {}),
  });
  return `/api/tts/audio/${encodeURIComponent(cacheKey)}?${qs.toString()}`;
}

let refreshInFlight: Promise<boolean> | null = null;

async function tryRefresh(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const rt = localStorage.getItem(REFRESH_KEY);
    if (!rt) return false;
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: rt }),
      });
      if (!res.ok) return false;
      const data = await res.json();
      setTokens(data.access_token, data.refresh_token);
      return true;
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export function refreshAccessToken(): Promise<boolean> {
  return tryRefresh();
}

async function fetchWithAuth(path: string, init: RequestInit = {}, retryAuth = true): Promise<Response> {
  const usedToken = getAccessToken();
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string>),
  };
  if (init.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (usedToken) {
    headers.Authorization = `Bearer ${usedToken}`;
  }

  const res = await fetch(path, { ...init, headers });
  const isRefreshExcluded = path === '/api/auth/login' || path === '/api/auth/refresh';
  if (res.status === 401 && retryAuth && !isRefreshExcluded) {
    const latestToken = getAccessToken();
    if (latestToken && latestToken !== usedToken) {
      return fetchWithAuth(path, init, false);
    }
    const refreshed = await tryRefresh();
    if (refreshed) {
      return fetchWithAuth(path, init, false);
    }
    if (getAccessToken() === usedToken) {
      clearTokens();
      window.dispatchEvent(new Event('wise-auth-expired'));
    }
  }
  return res;
}

export async function downloadAuthenticatedFile(path: string, fallbackFilename: string): Promise<void> {
  const res = await fetchWithAuth(path, { method: 'GET' });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const err = await res.json();
      if (err?.detail) msg = String(err.detail);
    } catch {
      // ignore non-json error body
    }
    throw new Error(msg);
  }
  const cd = res.headers.get('Content-Disposition') || '';
  const mUtf = cd.match(/filename\*=UTF-8''([^;]+)/i);
  const mStd = cd.match(/filename="?([^";]+)"?/i);
  let filename = fallbackFilename;
  if (mUtf && mUtf[1]) {
    try {
      filename = decodeURIComponent(mUtf[1].trim());
    } catch {
      filename = mUtf[1].trim();
    }
  } else if (mStd && mStd[1]) {
    filename = mStd[1].trim();
  }
  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  }
}

async function request<T>(path: string, init: RequestInit = {}, retryAuth = true): Promise<T> {
  const res = await fetchWithAuth(path, init, retryAuth);

  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const err = await res.json();
      if (err?.detail) msg = String(err.detail);
    } catch {
      // ignore non-json error body
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  // Auth
  login: (username: string, password: string) =>
    request<{ access_token: string; refresh_token: string; user: UserDto }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  me: () => request<UserDto>('/api/auth/me'),
  changePassword: (current_password: string, new_password: string) =>
    request<{ ok: boolean }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ current_password, new_password }),
    }),

  // System
  systemStatus: () => request<SystemStatusDto>('/api/system/status'),
  setDeployTestMode: (test_mode: boolean) =>
    request<{ ok: boolean; deploy: NonNullable<SystemStatusDto['deploy']> }>('/api/system/deploy-mode', {
      method: 'PUT',
      body: JSON.stringify({ test_mode }),
    }),

  // Scenarios
  scenarioTree: (search = '', refresh = false) =>
    request<ScenarioTreeResponse>(
      `/api/scenarios/tree?search=${encodeURIComponent(search)}${refresh ? '&refresh=true' : ''}`
    ),
  scenarioDetail: (
    siteCode: number,
    scenarioCode: number,
    forceRefresh = false,
    serverCode = 0,
    ignoreDraft = false
  ) =>
    request<ScenarioDetailDto>(
      `/api/scenarios/${siteCode}/${scenarioCode}?force_refresh=${forceRefresh ? 'true' : 'false'}&server_code=${serverCode}${ignoreDraft ? '&ignore_draft=true' : ''}`
    ),
  fetchScenarioFromDs: (site_code: number, scenario_code: number, server_code = 0, force_refresh = true) =>
    request<ScenarioDetailDto>('/api/scenarios/fetch-ds', {
      method: 'POST',
      body: JSON.stringify({ site_code, scenario_code, server_code, force_refresh }),
    }),
  nodeTemplates: () => request<{ items: NodeTemplateDto[] }>('/api/scenarios/node-templates'),
  previewCompile: (payload: {
    site_code: number;
    scenario_code: number;
    server_code?: number;
    scenario_flow?: string;
    nodes: ScenarioNodeDto[];
    edges: ScenarioEdgeDto[];
    start_err_defaults?: Record<string, string>;
  }) =>
    request<PreviewCompileResponse>('/api/scenarios/preview-compile', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  scenarioBackups: (siteCode: number, scenarioCode: number) =>
    request<{ oracle_connected: boolean; items: BackupSnapshotItem[] }>(
      `/api/scenarios/${siteCode}/${scenarioCode}/backups`
    ),
  loadBackupSnapshot: (siteCode: number, scenarioCode: number, backupName: string, serverCode = 0) =>
    request<ScenarioDetailDto & { backup_name: string }>(
      `/api/scenarios/${siteCode}/${scenarioCode}/backups/${encodeURIComponent(backupName)}?server_code=${serverCode}`
    ),
  compareServers: (siteCode: number, scenarioCode: number, forceRefresh = true) =>
    request<ServerCompareResponse>(
      `/api/scenarios/${siteCode}/${scenarioCode}/servers-status?force_refresh=${forceRefresh ? 'true' : 'false'}`
    ),

  // Local Scenarios (Create / Copy / Properties / Draft Save — SQLite-only, zero Oracle/DS writes)
  createLocalScenario: (payload: {
    site_code: number;
    scenario_code: number;
    scenario_name: string;
    description?: string;
    group_code?: number;
    group_name?: string;
    site_name?: string;
  }) =>
    request<ScenarioDetailDto>('/api/scenarios/local/create', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  copyLocalScenario: (payload: {
    source_site_code: number;
    source_scenario_code: number;
    target_site_code: number;
    target_scenario_code: number;
    scenario_name: string;
    description?: string;
    group_code?: number;
    group_name?: string;
    server_code?: number;
  }) =>
    request<ScenarioDetailDto>('/api/scenarios/local/copy', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateLocalProperties: (
    siteCode: number,
    scenarioCode: number,
    payload: { scenario_name?: string; description?: string; group_code?: number; group_name?: string }
  ) =>
    request<{
      site_code: number;
      scenario_code: number;
      scenario_name: string;
      description: string;
      group_code: number;
      group_name: string;
      is_local_draft: boolean;
    }>(`/api/scenarios/local/${siteCode}/${scenarioCode}/properties`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  saveLocalDraft: (
    siteCode: number,
    scenarioCode: number,
    payload: {
      server_code?: number;
      scenario_flow?: string;
      nodes: ScenarioNodeDto[];
      edges: ScenarioEdgeDto[];
      start_err_defaults?: Record<string, string>;
      groups: ScenarioGroupMeta[];
      locked_node_keys?: string[];
    }
  ) =>
    request<ScenarioDetailDto>(`/api/scenarios/local/${siteCode}/${scenarioCode}/draft`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteLocalScenario: (siteCode: number, scenarioCode: number) =>
    request<{ ok: boolean; was_local_draft: boolean }>(`/api/scenarios/local/${siteCode}/${scenarioCode}`, {
      method: 'DELETE',
    }),
  createLocalGroup: (payload: {
    site_code: number;
    group_name: string;
    group_code?: number;
    site_name?: string;
    description?: string;
  }) =>
    request<{
      site_code: number;
      group_code: number;
      group_name: string;
      site_name: string;
      description: string;
      is_local_group: boolean;
    }>('/api/scenarios/local/groups', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  renameLocalGroup: (siteCode: number, groupCode: number, payload: { group_name: string; description?: string }) =>
    request<{
      site_code: number;
      group_code: number;
      group_name: string;
      description: string;
      is_local_group: boolean;
    }>(`/api/scenarios/local/groups/${siteCode}/${groupCode}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteLocalGroup: (siteCode: number, groupCode: number) =>
    request<{ ok: boolean }>(`/api/scenarios/local/groups/${siteCode}/${groupCode}`, {
      method: 'DELETE',
    }),

  // Presets (Local SQLite CRUD)
  presets: () => request<{ items: ScenarioPresetDto[] }>('/api/presets'),
  createPreset: (payload: {
    name: string;
    description?: string;
    category?: string;
    nodes: ScenarioNodeDto[];
    edges: ScenarioEdgeDto[];
  }) =>
    request<ScenarioPresetDto>('/api/presets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updatePreset: (
    presetId: number,
    payload: {
      name?: string;
      description?: string;
      category?: string;
      nodes?: ScenarioNodeDto[];
      edges?: ScenarioEdgeDto[];
    }
  ) =>
    request<ScenarioPresetDto>(`/api/presets/${presetId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deletePreset: (presetId: number) =>
    request<{ ok: boolean; id: number }>(`/api/presets/${presetId}`, {
      method: 'DELETE',
    }),
  latestScan: () =>
    request<{ has_report: boolean; report: ScanReportDto | null; progress?: ScanProgressDto }>(
      '/api/scenarios/scan/latest'
    ),
  scanProgress: () => request<ScanProgressDto>('/api/scenarios/scan/progress'),
  runBatchScan: (payload: { force_refresh?: boolean; crawl_links?: boolean; max_crawl?: number; background?: boolean }) =>
    request<{ started?: boolean; progress?: ScanProgressDto } & Partial<ScanReportDto>>('/api/scenarios/scan', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Voices
  voices: (search = '', refresh = false) =>
    request<VoiceCatalogResponse>(
      `/api/voices?search=${encodeURIComponent(search)}${refresh ? '&refresh=true' : ''}`
    ),
  createVoiceFolder: (payload: {
    record_dir: string;
    site_code?: number | null;
    site_name?: string;
    class_name?: string;
    description?: string;
  }) =>
    request<VoiceFolderItem>('/api/voices/local/folders', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteVoiceFolder: (folderId: number, confirmText: string) =>
    request<{ ok: boolean; id: number; record_dir: string }>(
      `/api/voices/local/folders/${folderId}?confirm_text=${encodeURIComponent(confirmText)}`,
      { method: 'DELETE' }
    ),
  updateVoiceItem: (payload: {
    original_file_path: string;
    site_code?: number | null;
    site_name?: string;
    record_file_code?: number | null;
    record_dir: string;
    file_name: string;
    script_text: string;
    audio_base64?: string | null;
    audio_filename?: string | null;
    confirm_text: string;
  }) =>
    request<{
      ok: boolean;
      original_file_path: string;
      record_dir: string;
      file_name: string;
      file_path: string;
      script_text: string;
      is_locally_modified: boolean;
      has_local_audio: boolean;
      replaced_audio_bytes?: number | null;
      replaced_duration_sec?: number | null;
    }>('/api/voices/local/item', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteVoiceItem: (payload: {
    original_file_path: string;
    site_code?: number | null;
    site_name?: string;
    record_file_code?: number | null;
    record_dir?: string;
    file_name?: string;
    confirm_text: string;
  }) =>
    request<{ ok: boolean; original_file_path: string }>('/api/voices/local/item/delete', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  createVoiceFromTts: (payload: {
    text: string;
    voice_name?: string;
    speaking_rate?: number;
    pitch?: number;
    telephony_opt?: boolean;
    cache_key?: string | null;
    record_dir: string;
    file_name?: string;
    script_desc?: string;
    site_code?: number | null;
    site_name?: string;
  }) =>
    request<{
      ok: boolean;
      item: VoiceCatalogItem;
      duration_sec: number;
      vce_bytes_len: number;
      from_cache: boolean;
    }>('/api/voices/local/create-from-tts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Google Cloud TTS (Local synthesis, 8kHz .vce preview & comparison clips)
  ttsStatus: () => request<TtsStatusDto>('/api/tts/status'),
  updateTtsConfig: (payload: {
    api_key?: string;
    clear_key?: boolean;
    default_voice?: string;
    default_rate?: number;
    default_pitch?: number;
    default_telephony?: boolean;
  }) =>
    request<TtsStatusDto>('/api/tts/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  ttsVoices: (forceRefresh = false) =>
    request<{ ready: boolean; total: number; items: TtsVoiceItemDto[] }>(
      `/api/tts/voices?force_refresh=${forceRefresh ? 'true' : 'false'}`
    ),
  synthesizeTts: (payload: {
    text: string;
    voice_name: string;
    speaking_rate: number;
    pitch: number;
    telephony_opt: boolean;
  }) =>
    request<TtsSynthesizeResponse>('/api/tts/synthesize', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  ttsClips: () => request<{ total: number; items: TtsClipDto[] }>('/api/tts/clips'),
  saveTtsClip: (payload: {
    title: string;
    script_text: string;
    voice_name: string;
    speaking_rate: number;
    pitch: number;
    telephony_opt: boolean;
    cache_key: string;
    duration_sec: number;
    vce_bytes_len: number;
  }) =>
    request<TtsClipDto>('/api/tts/clips', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteTtsClip: (clipId: number) =>
    request<{ ok: boolean; id: number }>(`/api/tts/clips/${clipId}`, { method: 'DELETE' }),

  // Holidays
  holidayMatrix: (year: string, refresh = false) =>
    request<HolidayMatrixResponse>(
      `/api/holidays/matrix?year=${encodeURIComponent(year)}${refresh ? '&refresh=true' : ''}`
    ),
  upsertHolidayCell: (payload: {
    site_code: number;
    holiday_date: string;
    holiday_type?: string;
    holiday_desc?: string;
    delete?: boolean;
  }) =>
    request<{ ok: boolean; site_code: number; holiday_date: string; deleted: boolean }>('/api/holidays/local/cell', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  bulkUpsertHolidays: (payload: {
    holiday_date: string;
    end_date?: string;
    holiday_type: string;
    holiday_desc: string;
    site_codes: number[];
  }) =>
    request<{
      ok: boolean;
      holiday_date: string;
      end_date: string;
      date_count: number;
      applied_count: number;
      total_cells: number;
    }>('/api/holidays/local/bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateIvrSiteHolidayConfig: (
    siteCode: number,
    payload: { is_active?: boolean; default_holiday_policy?: 'HOLIDAY_OFF' | 'ALWAYS_OPEN'; note?: string }
  ) =>
    request<{
      ok: boolean;
      site_code: number;
      is_active: boolean;
      default_holiday_policy: 'HOLIDAY_OFF' | 'ALWAYS_OPEN';
      note: string;
      cleared_pending_count: number;
    }>(`/api/holidays/sites/${siteCode}/config`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  discardAllLocalHolidays: (year?: string) =>
    request<{ ok: boolean; year: string; deleted_count: number }>(
      `/api/holidays/local/pending${year && year.toLowerCase() !== 'all' ? `?year=${encodeURIComponent(year)}` : ''}`,
      { method: 'DELETE' }
    ),

  // Masters
  masterTable: (kind: string, search = '', refresh = false) =>
    request<MasterTableResponse>(
      `/api/masters/${encodeURIComponent(kind)}?search=${encodeURIComponent(search)}${refresh ? '&refresh=true' : ''}`
    ),

  // Audit
  auditLogs: (params: { keyword?: string; action?: string; status?: string; limit?: number; offset?: number }) => {
    const qs = new URLSearchParams();
    if (params.keyword) qs.set('keyword', params.keyword);
    if (params.action) qs.set('action', params.action);
    if (params.status) qs.set('status', params.status);
    qs.set('limit', String(params.limit ?? 50));
    if (params.offset && params.offset > 0) qs.set('offset', String(params.offset));
    return request<{ total: number; actions: string[]; items: AuditLogDto[] }>(`/api/audit?${qs.toString()}`);
  },

  // Users (ADMIN)
  users: () => request<{ total: number; items: UserDto[] }>('/api/users'),
  createUser: (payload: { username: string; display_name: string; password: string; role: string }) =>
    request<UserDto>('/api/users', { method: 'POST', body: JSON.stringify(payload) }),
  updateUser: (
    userId: number,
    payload: { display_name?: string; role?: string; is_active?: boolean; password?: string }
  ) =>
    request<UserDto>(`/api/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // Stage 3 Deployment, Backup & Rollback
  deployConfig: () => request<DeployConfigDto>('/api/deploy/config'),
  deployHistory: (params?: { target_id?: string; deploy_type?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.target_id) qs.set('target_id', params.target_id);
    if (params?.deploy_type) qs.set('deploy_type', params.deploy_type);
    if (params?.limit) qs.set('limit', String(params.limit));
    return request<{ total: number; items: DeployHistoryDto[] }>(`/api/deploy/history?${qs.toString()}`);
  },
  preflightScenarioDeploy: (payload: { site_code: number; scenario_code: number; server_codes: number[] }) =>
    request<ScenarioPreflightResponse>('/api/deploy/scenario/preflight', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  executeScenarioDeploy: (payload: {
    site_code: number;
    scenario_code: number;
    server_codes: number[];
    memo: string;
    confirm_text: string;
    include_linked_voices: boolean;
  }) =>
    request<{
      deploy_id: number;
      status: string;
      target_id: string;
      scenario_name: string;
      server_codes: number[];
      backup_name: string;
      readback_verified: boolean;
      oracle_synced: boolean;
      oracle_error: string | null;
      detail: Record<string, unknown>;
    }>('/api/deploy/scenario/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  rollbackScenarioDeploy: (payload: {
    site_code: number;
    scenario_code: number;
    server_codes: number[];
    deploy_history_id?: number;
    backup_name?: string;
    memo: string;
    confirm_text: string;
  }) =>
    request<{
      deploy_id: number;
      status: string;
      restored_from: string;
      pre_rollback_backup_name: string;
      server_codes: number[];
      readback_verified: boolean;
      oracle_synced: boolean;
      oracle_error: string | null;
    }>('/api/deploy/scenario/rollback', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  preflightVoiceSync: (server_codes: number[]) =>
    request<VoicePreflightResponse>('/api/deploy/voices/preflight', {
      method: 'POST',
      body: JSON.stringify({ server_codes }),
    }),
  executeVoiceSync: (payload: { server_codes: number[]; memo: string; confirm_text: string }) =>
    request<{
      deploy_id: number;
      status: string;
      uploaded_vce_count: number;
      oracle_synced: boolean;
      oracle_error: string | null;
      cleared_local: boolean;
    }>('/api/deploy/voices/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  preflightHolidaySync: (year?: string) =>
    request<HolidayPreflightResponse>('/api/deploy/holidays/preflight', {
      method: 'POST',
      body: JSON.stringify({ year: year || null }),
    }),
  executeHolidaySync: (payload: { year?: string; memo: string; confirm_text: string }) =>
    request<{
      deploy_id: number;
      status: string;
      oracle_result: { inserted: number; updated: number; deleted: number };
    }>('/api/deploy/holidays/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Genesys Holidays (TelOps PSDK Integration)
  genesysHolidayMatrix: (year: string, refresh = false) =>
    request<GenesysHolidayMatrixResponse>(
      `/api/holidays/genesys/matrix?year=${encodeURIComponent(year)}${refresh ? '&refresh=true' : ''}`
    ),
  genesysHolidayProfiles: () => request<GenesysProfilesResponse>('/api/holidays/genesys/profiles'),
  createGenesysProfile: (payload: {
    center_name: string;
    telops_center_code?: string | null;
    wise_site_code?: number | null;
    genesys_stat_table_name?: string | null;
    default_holiday_policy?: 'HOLIDAY_OFF' | 'ALWAYS_OPEN';
    has_ap?: boolean;
    ap_url?: string;
    location?: string;
    is_active?: boolean;
    note?: string;
  }) =>
    request<CenterHolidayProfileDto>('/api/holidays/genesys/profiles', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateGenesysProfile: (
    profileId: number,
    payload: Partial<{
      center_name: string;
      telops_center_code: string | null;
      wise_site_code: number | null;
      genesys_stat_table_name: string | null;
      default_holiday_policy: 'HOLIDAY_OFF' | 'ALWAYS_OPEN';
      has_ap: boolean;
      ap_url: string;
      location: string;
      sort_order: number;
      is_active: boolean;
      note: string;
    }>
  ) =>
    request<CenterHolidayProfileDto>(`/api/holidays/genesys/profiles/${profileId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteGenesysProfile: (profileId: number) =>
    request<{ ok: boolean; id: number }>(`/api/holidays/genesys/profiles/${profileId}`, {
      method: 'DELETE',
    }),
  syncTelOpsApProfiles: () =>
    request<{ ok: boolean; seeded: boolean; added: number; skipped: number }>('/api/holidays/genesys/profiles/sync-ap', {
      method: 'POST',
    }),
  bulkToggleGenesysProfilesActive: (payload: {
    is_active: boolean;
    profile_ids?: number[];
    target?: 'ivr_overlap';
  }) =>
    request<{
      ok: boolean;
      matched_count: number;
      updated_count: number;
      cleared_pending_count: number;
      is_active: boolean;
    }>('/api/holidays/genesys/profiles/bulk-active', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  upsertGenesysHolidayCell: (payload: {
    profile_id: number;
    holiday_date: string;
    holiday_desc?: string;
    delete?: boolean;
  }) =>
    request<{ ok: boolean; profile_id: number; holiday_date: string; deleted: boolean }>(
      '/api/holidays/genesys/local/cell',
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),
  bulkUpsertGenesysHolidays: (payload: {
    holiday_date: string;
    end_date?: string;
    holiday_desc: string;
    profile_ids: number[];
  }) =>
    request<{
      ok: boolean;
      holiday_date: string;
      end_date: string;
      date_count: number;
      applied_count: number;
      total_cells: number;
    }>('/api/holidays/genesys/local/bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  discardAllGenesysLocalHolidays: (year?: string) =>
    request<{ ok: boolean; year: string; deleted_count: number }>(
      `/api/holidays/genesys/local/pending${year && year.toLowerCase() !== 'all' ? `?year=${encodeURIComponent(year)}` : ''}`,
      { method: 'DELETE' }
    ),
  preflightGenesysHolidaySync: (year?: string) =>
    request<GenesysPreflightResponse>('/api/holidays/genesys/sync/preflight', {
      method: 'POST',
      body: JSON.stringify({ year: year || null }),
    }),
  executeGenesysHolidaySync: (payload: {
    year?: string;
    memo: string;
    confirm_text: string;
    auto_create_missing_tables?: boolean;
    only_change_keys?: string[];
  }) =>
    request<GenesysSyncExecuteResponse>('/api/holidays/genesys/sync/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  genesysCleanupConfig: () => request<GenesysCleanupConfigDto>('/api/holidays/genesys/cleanup/config'),
  saveGenesysCleanupConfig: (payload: { enabled: boolean; retention_days: number }) =>
    request<GenesysCleanupConfigDto>('/api/holidays/genesys/cleanup/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  executeGenesysCleanup: (payload: { older_than_days?: number; dry_run: boolean; confirm_text?: string }) =>
    request<GenesysCleanupExecuteResponse>('/api/holidays/genesys/cleanup/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  genesysStatDays: (year = 'all') =>
    request<GenesysStatDayListResponse>(`/api/holidays/genesys/stat-days?year=${encodeURIComponent(year)}`),
  createGenesysStatDay: (payload: { date: string; desc?: string; name?: string; enabled?: boolean }) =>
    request<GenesysStatDayDetailDto>('/api/holidays/genesys/stat-days', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateGenesysStatDay: (
    dbid: number,
    payload: { date?: string; desc?: string; name?: string; enabled?: boolean }
  ) =>
    request<GenesysStatDayDetailDto>(`/api/holidays/genesys/stat-days/${dbid}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteGenesysStatDay: (dbid: number, confirmText: string) =>
    request<GenesysStatDayDeleteResponse>(
      `/api/holidays/genesys/stat-days/${dbid}?confirm_text=${encodeURIComponent(confirmText)}`,
      { method: 'DELETE' }
    ),
};
