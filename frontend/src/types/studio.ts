export type UserRole = 'ADMIN' | 'EDITOR' | 'VIEWER';

export interface UserDto {
  id: number;
  username: string;
  display_name: string;
  role: UserRole;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string | null;
}

export interface SystemStatusDto {
  service: string;
  version: string;
  milestone: number;
  read_only: boolean;
  deploy?: {
    mode: 'READ_ONLY' | 'TEST_ONLY' | 'PROD_ENABLED' | 'ORACLE_ONLY' | string;
    test_mode?: boolean;
    can_toggle_test_mode?: boolean;
    ds_deploy_active: boolean;
    oracle_writes_active: boolean;
    allowed_servers: number[];
    env_allowed_servers?: number[];
  };
  oracle: {
    host: string;
    service_name: string;
    user: string;
    charset: string;
    configured: boolean;
    connected: boolean;
    mode: string;
    version: string | null;
    error: string | null;
    hint?: string;
  };
  ds: {
    host: string;
    reachable: boolean;
    latency_ms: number;
    message: string;
    download_path: string;
    backup_path: string;
    mode: string;
  };
  cache: {
    scenarios_xml: number;
    scenarios_vxml: number;
    voices_vce: number;
  };
  tts: {
    provider: string;
    ready: boolean;
  };
  telops?: {
    configured: boolean;
    noop: boolean;
    reachable: boolean;
    base_url: string;
    center_count?: number;
    ap_center_count?: number;
    message: string;
  };
}

export interface ScenarioTreeItem {
  site_code: number;
  scenario_code: number;
  file_name: string;
  scenario_name: string;
  description?: string;
  node_count?: number;
  warning_count?: number;
  cached: boolean;
  is_local_draft?: boolean;
  has_local_draft?: boolean;
  match_reasons: string[];
}

export interface ScenarioTreeGroup {
  group_code: number;
  group_name: string;
  description?: string;
  is_local_group?: boolean;
  scenarios: ScenarioTreeItem[];
}

export interface ScenarioTreeSite {
  site_code: number;
  site_name: string;
  groups: ScenarioTreeGroup[];
}

export interface ScenarioTreeResponse {
  source_mode: string;
  oracle_connected: boolean;
  site_count: number;
  scenario_count: number;
  cached_count: number;
  sites: ScenarioTreeSite[];
}

export interface VoiceRefDto {
  record_file_code: number | null;
  seq: number;
  kind: string;
  subkind: string;
  file_path: string;
  var_name: string;
  front?: string;
  back?: string;
  source_field: string;
  raw_entry?: string;
  script_text: string | null;
}

export interface ScenarioNodeDto {
  key: string;
  tablekind: number;
  kind_code: string;
  kind_label: string;
  category: string;
  tabletext: string;
  memo: string;
  x: number;
  y: number;
  width: number;
  height: number;
  is_orphan: boolean;
  is_memo: boolean;
  component_tag: string | null;
  common: Record<string, string>;
  properties: Record<string, Record<string, string>>;
  voices: VoiceRefDto[];
  variables: Array<Record<string, string>>;
  transfer_info: Record<string, string> | null;
  link_scenario: string | null;
  link_component?: { type?: string; scenario_file?: string; component_index?: string } | null;
  server_comm: Record<string, unknown> | null;
  mobile_play?: { template_file?: string; template_string?: string } | null;
  mobile_server?: Record<string, unknown> | null;
  user_vxml?: string | null;
  raw_xml: string;
  raw_xml_override?: string;
}

export interface ScenarioEdgeDto {
  id: string;
  source: string;
  target: string;
  org_kind: number;
  dst_kind: number;
  text: string;
  tag: string;
  tag_type: string;
  tag_index: string;
  tag_value: string;
  condition: string;
  condition_expr: string;
  label: string;
  enabled: boolean;
  points: Array<{ x: number; y: number }>;
}

export interface ValidationWarningDto {
  code: string;
  severity: 'warn' | 'error' | 'info';
  node_key: string | null;
  message: string;
  detail?: Record<string, unknown>;
}

export interface GoldenFormResultDto {
  form_id: string;
  status: string;
  oracle_dependent: boolean;
  diff_lines: string[];
}

export interface GoldenResultDto {
  site_code: number;
  scenario_code: number;
  file_name: string;
  total_ref_forms: number;
  total_compiled_forms: number;
  exact_match_forms: number;
  structural_match_forms: number;
  oracle_deferred_forms: number;
  diff_forms: number;
  match_rate: number;
  parse_error: string | null;
  forms: GoldenFormResultDto[];
  unified_diff: string;
}

export interface ScenarioDetailDto {
  site_code: number;
  scenario_code: number;
  file_name: string;
  encoding: string;
  scenario_flow: string;
  start_key: string | null;
  from_cache: boolean;
  xml_size: number;
  vxml_size: number;
  vxml_error: string | null;
  stats: {
    node_count: number;
    edge_count: number;
    orphan_count: number;
    warning_count: number;
    unique_voice_count: number;
    linked_scenarios: string[];
    tablekind_counts: Record<string, number>;
  };
  nodes: ScenarioNodeDto[];
  edges: ScenarioEdgeDto[];
  warnings: ValidationWarningDto[];
  start_err_defaults: Record<string, string>;
  compiled_forms: Record<string, string>;
  golden: GoldenResultDto | null;
  raw_xml: string;
  compiled_vxml: string;
  reference_vxml: string | null;
  server_code?: number;
  scenario_name?: string;
  description?: string;
  group_name?: string;
  site_name?: string;
  is_local_draft?: boolean;
  has_local_draft?: boolean;
  groups?: ScenarioGroupMeta[];
  locked_node_keys?: string[];
}

export interface ScenarioGroupMeta {
  id: string;
  name: string;
  nodeKeys: string[];
  color?: string;
  collapsed?: boolean;
}

export interface ScenarioPresetDto {
  id: number;
  name: string;
  description: string;
  category: string;
  node_count: number;
  edge_count: number;
  nodes: ScenarioNodeDto[];
  edges: ScenarioEdgeDto[];
  is_builtin: boolean;
  created_by: string;
  updated_by: string;
  created_at: string | null;
  updated_at: string | null;
}

export interface NodeTemplateDto {
  tablekind: number;
  code: string;
  label: string;
  category: string;
  tag: string;
  table_only: boolean;
  default_properties: Record<string, Record<string, string>>;
}

export interface PreviewCompileResponse {
  site_code: number;
  scenario_code: number;
  valid: boolean;
  vxml_parse_error: string | null;
  xml_bytes_len: number;
  xml_text: string;
  vxml_text: string;
  xml_diff: string;
  vxml_diff: string;
  graph: {
    nodes: ScenarioNodeDto[];
    edges: ScenarioEdgeDto[];
    warnings: ValidationWarningDto[];
    stats: ScenarioDetailDto['stats'];
    start_err_defaults: Record<string, string>;
  };
  golden_vs_ds: GoldenResultDto | null;
}

export interface BackupSnapshotItem {
  backup_code: number;
  backup_name: string;
  backup_datetime: string;
  update_user: string;
  backup_desc: string;
  client_ip: string;
  copy_count: number;
}

export interface ServerCompareItem {
  server_code: number;
  name: string;
  ip: string;
  role: string;
  exists: boolean;
  size: number;
  sha256: string | null;
  elapsed_ms: number;
  error: string | null;
  matches_primary: boolean;
}

export interface ServerCompareResponse {
  site_code: number;
  scenario_code: number;
  all_synced: boolean;
  servers: ServerCompareItem[];
}

export interface VoiceUsageItem {
  site_code: number;
  scenario_code: number;
  file_name: string;
  node_key: string;
  node_label: string;
  node_memo: string;
  source_field: string;
  is_orphan: boolean;
}

export interface VoiceFolderItem {
  id: number | null;
  record_dir: string;
  site_code?: number | null;
  site_name: string;
  class_name: string;
  description: string;
  is_local_folder: boolean;
  file_count: number;
}

export interface VoiceCatalogItem {
  site_code?: number | null;
  site_name?: string;
  record_file_code: number | null;
  original_file_path?: string;
  file_path: string;
  record_dir: string;
  file_name: string;
  class_name: string;
  script_text: string;
  usage_count: number;
  usages: VoiceUsageItem[];
  source: string;
  is_locally_modified?: boolean;
  has_local_audio?: boolean;
  updated_by?: string | null;
  updated_at?: string | null;
}

export interface VoiceCatalogResponse {
  source_mode: string;
  total: number;
  pending_change_count?: number;
  pending_deleted_count?: number;
  folders?: VoiceFolderItem[];
  items: VoiceCatalogItem[];
}

export interface HolidayMatrixSite {
  site_code: number;
  site_name: string;
  is_active?: boolean;
  default_holiday_policy?: 'HOLIDAY_OFF' | 'ALWAYS_OPEN';
  note?: string;
}

export interface HolidayMatrixResponse {
  oracle_connected: boolean;
  year: string;
  available_years?: string[];
  site_count?: number;
  all_site_count?: number;
  disabled_site_count?: number;
  date_count?: number;
  local_change_count?: number;
  sites: HolidayMatrixSite[];
  dates: Array<{
    date: string;
    formatted_date: string;
    summary_desc: string;
    present_count: number;
    missing_count: number;
    missing_sites: number[];
    cells: Record<string, { holiday_type: string; type_label: string; desc: string; is_local?: boolean }>;
  }>;
  message?: string;
}

export interface ScanProgressDto {
  running: boolean;
  done: number;
  total: number;
  current_file: string;
  started_at: string | null;
  finished_at: string | null;
  last_error: string | null;
  last_report_id: number | null;
}

export interface MasterTableResponse {
  kind: string;
  table_name: string;
  oracle_connected: boolean;
  total: number;
  items: Array<Record<string, unknown>>;
  message?: string;
}

export interface ScanReportDto {
  report_id?: number;
  created_at?: string;
  created_by?: string;
  source_mode: string;
  oracle_connected: boolean;
  total_scenarios: number;
  scanned_ok: number;
  failed_count: number;
  tablekind_stats: Array<{
    tablekind: number;
    code: string;
    label: string;
    category: string;
    node_count: number;
    scenario_count: number;
  }>;
  orphan_count: number;
  orphan_nodes: Array<{
    site_code: number;
    scenario_code: number;
    file_name: string;
    node_key: string;
    code: string;
    message: string;
  }>;
  holiday_warning_count: number;
  holiday_warnings: Array<{
    site_code: number;
    scenario_code: number;
    file_name: string;
    node_key: string;
    code: string;
    message: string;
    detail?: Record<string, unknown>;
  }>;
  missing_voice_count: number;
  missing_voices: Array<{
    site_code: number;
    scenario_code: number;
    file_name: string;
    node_key: string;
    code: string;
    message: string;
  }>;
  golden_summary: {
    tested_scenarios: number;
    perfect_scenarios: number;
    total_ref_forms: number;
    matched_forms: number;
    exact_forms: number;
    oracle_deferred_forms: number;
    diff_forms: number;
    overall_match_rate: number;
  };
  golden_scenarios: Array<{
    site_code: number;
    scenario_code: number;
    file_name: string;
    ref_forms: number;
    compiled_forms: number;
    exact_forms: number;
    oracle_deferred_forms: number;
    diff_forms: number;
    match_rate: number;
    parse_error: string | null;
    diff_form_ids: string[];
  }>;
  failed_scenarios: Array<{
    site_code: number;
    scenario_code: number;
    file_name: string;
    error: string;
  }>;
}

export interface AuditLogDto {
  id: number;
  created_at: string;
  username: string;
  role: string;
  action: string;
  target_type: string;
  target_id: string;
  status: string;
  summary: string;
  diff_json: string | null;
  client_ip: string | null;
}

export type NavTabId =
  | 'scenarios'
  | 'voices'
  | 'holidays'
  | 'masters'
  | 'analyzer'
  | 'audit'
  | 'users';

export interface TtsTierUsageDto {
  tier: string;
  label: string;
  used_chars: number;
  free_chars: number;
  usage_pct: number;
  requests: number;
  estimated_usd: number;
  price_per_1m_usd: number;
}

export interface TtsMonthlyUsageDto {
  month: string;
  total_billed_chars: number;
  cached_hits: number;
  estimated_usd: number;
  tiers: TtsTierUsageDto[];
}

export interface TtsStatusDto {
  provider: string;
  ready: boolean;
  key_source: 'db' | 'env' | 'none';
  masked_key: string;
  max_chars: number;
  defaults: {
    default_voice: string;
    default_rate: number;
    default_pitch: number;
    default_telephony: boolean;
  };
  usage: TtsMonthlyUsageDto;
  clip_count: number;
  verified_voice_count?: number;
}

export interface TtsVoiceItemDto {
  name: string;
  gender: string;
  tier: string;
  tier_label?: string;
  free_chars?: number;
  supports_pitch: boolean;
  supports_telephony: boolean;
  recommended: boolean;
  hint: string;
}

export interface TtsSynthesizeResponse {
  cache_key: string;
  voice_name: string;
  model_tier: string;
  speaking_rate: number;
  pitch: number;
  telephony_opt: boolean;
  char_count: number;
  from_cache: boolean;
  duration_sec: number;
  vce_bytes_len: number;
  usage: TtsMonthlyUsageDto;
}

export interface TtsClipDto {
  id: number;
  title: string;
  script_text: string;
  voice_name: string;
  model_tier: string;
  speaking_rate: number;
  pitch: number;
  telephony_opt: boolean;
  cache_key: string;
  duration_sec: number;
  vce_bytes_len: number;
  created_by: string;
  created_at: string | null;
  expires_at?: string | null;
  days_remaining?: number;
}

export interface DeployServerInfo {
  device_code: number;
  device_desc: string;
  device_ip: string;
  role: string;
  is_test: boolean;
  is_prod: boolean;
  env_allowed: boolean;
  user_allowed: boolean;
  can_deploy: boolean;
}

export interface DeployConfigDto {
  deploy_mode: 'READ_ONLY' | 'TEST_ONLY' | 'PROD_ENABLED' | 'ORACLE_ONLY' | string;
  wise_read_only: boolean;
  ds_deploy_active: boolean;
  oracle_writes_active: boolean;
  allowed_server_codes: number[];
  user_role: UserRole;
  servers: DeployServerInfo[];
}

export interface ScenarioPreflightServer extends DeployServerInfo {
  live_exists: boolean;
  live_xml_sha256: string;
  live_xml_bytes: number;
  differs_from_live: boolean;
  probe_error: string | null;
}

export interface ScenarioPreflightResponse {
  site_code: number;
  scenario_code: number;
  target_id: string;
  scenario_name: string;
  source_kind: string;
  deploy_mode: string;
  oracle_writes_active: boolean;
  can_execute: boolean;
  block_reasons: string[];
  required_confirm_text: string;
  has_prod_target: boolean;
  xml_bytes_len: number;
  vxml_bytes_len: number;
  xml_sha256: string;
  vxml_sha256: string;
  node_count: number;
  edge_count: number;
  warnings: Array<{ code?: string; message?: string; node_key?: string }>;
  compile_warnings: string[];
  linked_local_voices: Array<{
    id: number;
    site_code: number;
    record_dir: string;
    file_name: string;
    file_path: string;
    script_text: string;
    size_bytes: number;
  }>;
  backup_name_preview: string;
  servers: ScenarioPreflightServer[];
}

export interface DeployHistoryDto {
  id: number;
  created_at: string | null;
  actor: string;
  role: string;
  deploy_type: 'SCENARIO' | 'ROLLBACK' | 'VOICE' | 'HOLIDAY' | string;
  target_id: string;
  target_name: string;
  server_codes: number[];
  backup_name: string;
  has_backup_snapshot: boolean;
  deployed_xml_sha256: string;
  deployed_vxml_sha256: string;
  oracle_synced: boolean;
  readback_verified: boolean;
  status: string;
  memo: string;
  detail: Record<string, unknown>;
  client_ip: string | null;
}

export interface VoicePreflightResponse {
  deploy_mode: string;
  oracle_writes_active: boolean;
  can_execute: boolean;
  block_reasons: string[];
  required_confirm_text: string;
  has_prod_target: boolean;
  folder_count: number;
  item_count: number;
  binary_upload_count: number;
  folders: Array<{ id: number; site_code: number | null; site_name: string; record_dir: string; class_name: string }>;
  items: Array<{
    id: number;
    original_file_path: string;
    site_code: number | null;
    site_name: string;
    record_dir: string;
    file_name: string;
    file_path: string;
    script_text: string;
    has_audio_binary: boolean;
    audio_bytes: number;
    is_local_only: boolean;
    is_deleted: boolean;
  }>;
  servers: DeployServerInfo[];
}

export interface HolidayPreflightResponse {
  year: string;
  deploy_mode: string;
  oracle_writes_active: boolean;
  can_execute: boolean;
  block_reasons: string[];
  required_confirm_text: string;
  counts: { INSERT: number; UPDATE: number; DELETE: number };
  total_changes: number;
  changes: Array<{
    op: 'INSERT' | 'UPDATE' | 'DELETE';
    site_code: number;
    site_name: string;
    holiday_date: string;
    holiday_type: string;
    holiday_desc: string;
    is_deleted: boolean;
    before: { holiday_type: string; holiday_desc: string } | null;
  }>;
}

export interface CenterHolidayProfileDto {
  id: number;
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
  table_exists_in_cme: boolean;
  stat_table_dbid: number | null;
  is_test_table: boolean;
  ivr_overlap?: boolean;
  ivr_site_code?: number | null;
  ivr_site_name?: string | null;
  updated_by?: string;
  updated_at?: string | null;
}

export interface GenesysHolidayCell {
  desc: string;
  stat_day_dbid: number | null;
  stat_day_name: string;
  state: string;
  is_local: boolean;
  local_op: 'ADD' | 'UPDATE' | null;
}

export interface GenesysHolidayRow {
  date: string;
  formatted_date: string;
  summary_desc: string;
  present_count: number;
  cells: Record<string, GenesysHolidayCell>;
}

export interface GenesysHolidayMatrixResponse {
  telops_connected: boolean;
  noop_mode: boolean;
  year: string;
  available_years: string[];
  profile_count: number;
  disabled_profile_count?: number;
  all_profile_count: number;
  date_count: number;
  local_change_count: number;
  total_local_pending: number;
  live_stat_tables: string[];
  profiles: CenterHolidayProfileDto[];
  dates: GenesysHolidayRow[];
  message?: string;
}

export interface TelOpsCenterItem {
  center_code: string;
  center_name: string;
  location: string;
  has_ap: boolean;
  ap_url: string;
  ap_enabled: boolean;
  use_ivr: boolean;
  in_dial_plan: boolean;
  note: string;
}

export interface LiveStatTableSummary {
  dbid: number;
  name: string;
  type: string;
  state: string;
  stat_day_count: number;
  stat_day_dbids: number[];
}

export interface GenesysProfilesResponse {
  telops_connected: boolean;
  noop_mode: boolean;
  total: number;
  profiles: CenterHolidayProfileDto[];
  telops_centers: TelOpsCenterItem[];
  live_stat_tables: LiveStatTableSummary[];
}

export interface GenesysPreflightChange {
  change_key: string;
  op: 'ADD' | 'UPDATE' | 'REMOVE';
  profile_id: number;
  center_name: string;
  stat_table_name: string;
  table_exists_in_cme: boolean;
  will_create_table: boolean;
  is_test_table: boolean;
  holiday_date: string;
  holiday_desc: string;
  is_deleted: boolean;
  before: Record<string, unknown> | null;
}

export interface GenesysPreflightResponse {
  year: string;
  deploy_mode: string;
  test_mode: boolean;
  telops_connected: boolean;
  can_execute: boolean;
  block_reasons: string[];
  required_confirm_text: string;
  counts: { ADD: number; UPDATE: number; REMOVE: number };
  total_changes: number;
  new_table_count: number;
  changes: GenesysPreflightChange[];
}

export interface GenesysSyncOutcomeItem {
  date: string;
  table_name: string;
  center_name: string;
  action: 'ADD' | 'REMOVE' | string;
  status: 'OK' | 'SKIPPED' | 'FAILED' | string;
  created_table: boolean;
  stat_day_dbid: number | null;
  stat_day_name: string;
  message: string;
  change_keys: string[];
}

export interface GenesysSyncExecuteResponse {
  deploy_id: number;
  status: 'OK' | 'PARTIAL' | 'FAILED' | string;
  ok: boolean;
  partial: boolean;
  total: number;
  succeeded: number;
  skipped: number;
  failed: number;
  cleared_count: number;
  failed_change_keys: string[];
  results: GenesysSyncOutcomeItem[];
}

export interface GenesysCleanupConfigDto {
  noop: boolean;
  enabled: boolean;
  retention_days: number;
  last_run_at: string;
  last_run_status: string;
  last_deleted_count: number;
  last_message: string;
}

export interface GenesysCleanupCandidateDto {
  dbid: number;
  name: string;
  date: string;
  formatted_date: string;
  linked_tables: string[];
}

export interface GenesysCleanupExecuteResponse {
  dry_run: boolean;
  older_than_days: number;
  cutoff_date: string;
  candidate_count: number;
  detached_table_count: number;
  deleted_day_count: number;
  failed_count: number;
  candidates: GenesysCleanupCandidateDto[];
  errors: string[];
}

export interface GenesysStatDayDetailDto {
  dbid: number;
  name: string;
  date: string;
  formatted_date: string;
  desc: string;
  state: string;
  enabled: boolean;
  start_time: number;
  end_time: number;
  is_day_of_week: boolean;
  studio_managed: boolean;
  linked_table_count: number;
  linked_tables: string[];
}

export interface GenesysStatDayListResponse {
  connected: boolean;
  noop: boolean;
  year: string;
  total_count: number;
  available_years: string[];
  items: GenesysStatDayDetailDto[];
  message: string;
  deploy_mode?: string;
  test_mode?: boolean;
  read_only?: boolean;
}

export interface GenesysStatDayDeleteResponse {
  ok: boolean;
  dbid: number;
  name: string;
  detached_tables: string[];
  message: string;
}
