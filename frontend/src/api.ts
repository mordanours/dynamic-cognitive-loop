export type DomainSlug = string;
export type NodeType = 'knowledge' | 'decision' | 'summary';
export type Bandwidth = 'low' | 'medium' | 'high';
export type ProviderType = 'deepseek' | 'openai_compatible' | 'local';
export type EdgeRelationType =
  | 'explains'
  | 'formula_def'
  | 'same_concept'
  | 'extends'
  | 'supports'
  | 'contrasts'
  | 'summarizes';

export interface NodeEdge {
  id: string;
  user_id?: string;
  source_id: string;
  target_id: string;
  relation_type: EdgeRelationType;
  anchor_text: string;
  rationale: string;
  origin: 'ai' | 'user';
  created_at: string;
  source_title?: string;
  source_keyword?: string;
  source_domain?: string;
  source_folder?: string;
  target_title?: string;
  target_keyword?: string;
  target_domain?: string;
  target_folder?: string;
  target_type?: NodeType;
}

export interface UserDomain {
  id: string;
  slug: string;
  name: string;
  description: string;
  color: string;
  sort_order: number;
  is_archived: number;
}

export interface NodeAttachment {
  id: string;
  filename: string;
  content_type: string;
  is_image: number;
}

export interface RichBlock {
  title: string;
  markdown: string;
}

export interface StreamItem {
  id: string;
  source: string;
  domain_hint: DomainSlug;
  raw_content: string;
  token_count: number;
  status: string;
  created_at: string;
}

export interface CrystallizedNode {
  id: string;
  domain_slug: DomainSlug;
  schema_version: number;
  node_type: NodeType;
  folder_path: string;
  short_keyword: string;
  title: string;
  atomic_claim: string;
  payload: Record<string, unknown>;
  rich_blocks?: RichBlock[];
  attachments?: NodeAttachment[];
  confidence: number;
  conversion_weight: number;
  status: string;
  discarded_noise?: string;
  compression_ratio?: number;
  needs_verification?: number;
  created_at: string;
}

export interface ActionExperiment {
  id: string;
  node_id: string;
  node_title?: string;
  domain_slug?: DomainSlug;
  atomic_claim?: string;
  conversion_weight?: number;
  theoretical_basis?: string;
  hypothesis: string;
  trigger_condition: string;
  micro_action: string;
  success_metric: string;
  bandwidth_cost: Bandwidth;
  status: string;
  check_in_at?: string;
  created_at: string;
}

export interface Metrics {
  dcr_percent: number;
  avg_compression_ratio: number;
  avg_conversion_weight: number;
  stream_total: number;
  stream_inbox: number;
  nodes_total: number;
  actions_total: number;
  actions_verified: number;
  actions_succeeded: number;
}

export interface ProviderProfile {
  label: string;
  base_url: string;
  api_key: string;
  fast_model: string;
  reasoning_model: string;
  has_api_key?: boolean;
  api_key_masked?: string;
}

export interface VisionConfig {
  enabled: boolean;
  base_url: string;
  api_key: string;
  model: string;
  has_api_key?: boolean;
  api_key_masked?: string;
}

export interface LLMSettings {
  active_provider: ProviderType;
  profiles: Record<ProviderType, ProviderProfile>;
  vision?: VisionConfig;
}

export interface ArchitectProposal {
  id: string;
  domain_slug: DomainSlug;
  proposal_type: 'merge_duplicates' | 'deprecate_low_utility' | 'evolve_schema';
  target_node_ids: string[];
  target_nodes: {
    id: string;
    node_type?: NodeType;
    short_keyword?: string;
    title: string;
    atomic_claim: string;
    payload?: Record<string, unknown>;
    conversion_weight: number;
  }[];
  proposed_node?: {
    node_type?: NodeType;
    folder_path?: string;
    short_keyword?: string;
    title?: string;
    atomic_claim?: string;
    payload?: Record<string, unknown>;
    // For evolve_schema proposals
    from_version?: number;
    to_version?: number;
    from_schema?: { properties?: Record<string, { title?: string }> };
    to_schema?: { properties?: Record<string, { title?: string }> };
    migrated_nodes?: {
      node_id: string;
      title: string;
      old_payload: Record<string, unknown>;
      new_payload: Record<string, unknown>;
    }[];
  };
  rationale: string;
  status: string;
  created_at: string;
}

export interface CustomSchemaField {
  key: string;
  title: string;
  description?: string;
}

export interface SchemaEvolutionStatus {
  domain_slug: DomainSlug;
  current_version: number;
  current_tier: number;
  next_version: number;
  suggested_fields: CustomSchemaField[];
  actions_verified: number;
  socratic_logs_count: number;
  recommended_threshold: number;
  active_nodes_to_migrate: number;
}

export type DifficultyLevel = 'easy' | 'medium' | 'hard';

export interface SocraticChallenge {
  node_id: string;
  node_title: string;
  difficulty: DifficultyLevel;
  scenario_question: string;
  hint: string;
}

export interface SocraticEvalResult {
  log_id: string;
  node_id: string;
  rating: number;
  feedback: string;
  blind_spot_note: string;
  card_evolution_note: string;
  next_review_days: number;
}

export interface SocraticLog {
  id: string;
  node_id: string;
  node_title: string;
  short_keyword: string;
  difficulty: DifficultyLevel;
  question: string;
  user_answer: string;
  rating: number;
  feedback: string;
  blind_spot_note: string;
  card_evolution_note: string;
  created_at: string;
}

export interface DomainFolder {
  id: string;
  domain_slug: DomainSlug;
  folder_name: string;
  parent_id?: string | null;
  is_system: number;
  created_at: string;
}

export interface AuthUser {
  id: string;
  username?: string;
  nickname: string;
  role: string;
}

const TOKEN_KEY = 'dcl_auth_token';
let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: () => void) {
  unauthorizedHandler = fn;
}

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(url, {
    ...init,
    headers,
  });
  if (res.status === 401) {
    setStoredToken(null);
    unauthorizedHandler?.();
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || '请求失败');
  }
  return res.json();
}

export const api = {
  getAuthConfig: () => req<{ invite_required: boolean; has_users: boolean }>('/api/auth/config'),
  register: (payload: { username: string; password: string; nickname?: string; invite_code?: string }) =>
    req<{ access_token: string; user: AuthUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  login: (payload: { username: string; password: string }) =>
    req<{ access_token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  me: () => req<AuthUser>('/api/auth/me'),
  getMetrics: () => req<Metrics>('/api/metrics'),
  getProfile: () => req<{ current_bandwidth: Bandwidth; domain_mastery: Record<string, { tier: number; actions_verified: number }> }>('/api/profile'),
  setBandwidth: (bandwidth: Bandwidth) =>
    req<{ current_bandwidth: Bandwidth }>('/api/profile/bandwidth', {
      method: 'PATCH',
      body: JSON.stringify({ bandwidth }),
    }),
  listStream: () => req<StreamItem[]>('/api/stream'),
  createStream: (raw_content: string, domain_hint: DomainSlug, attachment_ids: string[] = []) =>
    req<StreamItem>('/api/stream', {
      method: 'POST',
      body: JSON.stringify({ raw_content, domain_hint, attachment_ids }),
    }),
  uploadFile: async (file: File) => {
    const token = getStoredToken();
    const form = new FormData();
    form.append('file', file);
    const res = await fetch('/api/files/upload', {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: res.statusText }));
      throw new Error(err.detail || '上传失败');
    }
    return res.json() as Promise<{
      file_id: string;
      filename: string;
      content_type: string;
      is_image: boolean;
      extracted_text: string;
      vision_used: boolean;
    }>;
  },
  deleteStream: (id: string) => req<{ deleted: string }>(`/api/stream/${id}`, { method: 'DELETE' }),
  distillStream: (stream_id: string, domain_slug: DomainSlug) =>
    req<{
      stream_id: string;
      discarded_noise_summary: string;
      compression_ratio: number;
      nodes: CrystallizedNode[];
    }>('/api/nodes/distill', {
      method: 'POST',
      body: JSON.stringify({ stream_id, domain_slug }),
    }),
  listNodes: () => req<CrystallizedNode[]>('/api/nodes'),
  createNode: (payload: {
    domain_slug: DomainSlug;
    node_type: NodeType;
    folder_path: string;
    short_keyword?: string;
    title: string;
    atomic_claim: string;
    payload?: Record<string, unknown>;
    rich_blocks?: RichBlock[];
    confidence?: number;
    conversion_weight?: number;
  }) =>
    req<CrystallizedNode>('/api/nodes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateNode: (
    node_id: string,
    payload: {
      node_type?: NodeType;
      folder_path?: string;
      short_keyword?: string;
      title?: string;
      atomic_claim?: string;
      payload?: Record<string, unknown>;
      rich_blocks?: RichBlock[];
      confidence?: number;
      conversion_weight?: number;
    },
  ) =>
    req<CrystallizedNode>(`/api/nodes/${node_id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteNode: (node_id: string) =>
    req<{ deleted: string }>(`/api/nodes/${node_id}`, {
      method: 'DELETE',
    }),
  listEdges: (domain_slug?: DomainSlug, node_id?: string) => {
    const qs = new URLSearchParams();
    if (domain_slug) qs.set('domain_slug', domain_slug);
    if (node_id) qs.set('node_id', node_id);
    const q = qs.toString();
    return req<NodeEdge[]>(q ? `/api/nodes/edges?${q}` : '/api/nodes/edges');
  },
  createEdge: (payload: {
    source_id: string;
    target_id: string;
    relation_type: EdgeRelationType;
    anchor_text?: string;
    rationale?: string;
  }) =>
    req<NodeEdge>('/api/nodes/edges', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateEdge: (
    edge_id: string,
    payload: {
      target_id?: string;
      relation_type?: EdgeRelationType;
      anchor_text?: string;
      rationale?: string;
    },
  ) =>
    req<NodeEdge>(`/api/nodes/edges/${edge_id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteEdge: (edge_id: string) =>
    req<{ deleted: string }>(`/api/nodes/edges/${edge_id}`, {
      method: 'DELETE',
    }),
  discoverLinks: (domain_slug: DomainSlug, folder_path?: string | null) =>
    req<{ domain_slug: string; created_count: number; edges: NodeEdge[] }>('/api/nodes/discover-links', {
      method: 'POST',
      body: JSON.stringify({ domain_slug, folder_path: folder_path || null }),
    }),
  listActions: () => req<ActionExperiment[]>('/api/actions'),
  proposeAction: (node_id: string) =>
    req<ActionExperiment>('/api/actions/propose', {
      method: 'POST',
      body: JSON.stringify({ node_id }),
    }),
  auditAction: (
    action_id: string,
    payload: {
      executed: boolean;
      outcome_score: number;
      friction_tag: string;
      user_reflection: string;
    },
  ) =>
    req<{ audit_id: string; calibration_delta: Record<string, unknown> }>(
      `/api/actions/${action_id}/audit`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  getLLMSettings: () => req<LLMSettings>('/api/settings/llm'),
  saveLLMSettings: (settings: LLMSettings) =>
    req<LLMSettings>('/api/settings/llm', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
  testLLM: () =>
    req<{ status: string; model: string; reply: string }>('/api/settings/llm/test', {
      method: 'POST',
    }),
  scanDomain: (domain_slug: DomainSlug) =>
    req<{ summary: string; created_proposals: ArchitectProposal[] }>('/api/architect/scan', {
      method: 'POST',
      body: JSON.stringify({ domain_slug }),
    }),
  listProposals: (domain_slug?: DomainSlug) =>
    req<ArchitectProposal[]>(
      domain_slug ? `/api/architect/proposals?domain_slug=${domain_slug}` : '/api/architect/proposals',
    ),
  approveProposal: (id: string) =>
    req<{ proposal_id: string; status: string }>(`/api/architect/proposals/${id}/approve`, {
      method: 'POST',
    }),
  rejectProposal: (id: string) =>
    req<{ proposal_id: string; status: string }>(`/api/architect/proposals/${id}/reject`, {
      method: 'POST',
    }),
  refineProposal: (id: string, user_suggestion: string) =>
    req<{ proposal_id: string; rationale: string }>(`/api/architect/proposals/${id}/refine`, {
      method: 'POST',
      body: JSON.stringify({ user_suggestion }),
    }),
  getDueSocratic: () =>
    req<{ suppressed_by_low_bandwidth: boolean; due_nodes: CrystallizedNode[] }>('/api/socratic/due'),
  getSocraticHistory: (node_id?: string) =>
    req<SocraticLog[]>(
      node_id ? `/api/socratic/history?node_id=${node_id}` : '/api/socratic/history',
    ),
  generateSocraticChallenge: (node_id: string, difficulty: DifficultyLevel = 'medium') =>
    req<SocraticChallenge>('/api/socratic/challenge', {
      method: 'POST',
      body: JSON.stringify({ node_id, difficulty }),
    }),
  evaluateSocraticAnswer: (
    node_id: string,
    question: string,
    user_answer: string,
    difficulty: DifficultyLevel = 'medium',
  ) =>
    req<SocraticEvalResult>('/api/socratic/evaluate', {
      method: 'POST',
      body: JSON.stringify({ node_id, question, user_answer, difficulty }),
    }),
  listDomains: () => req<UserDomain[]>('/api/domains'),
  createDomain: (name: string, description = '', color = 'indigo') =>
    req<UserDomain>('/api/domains', {
      method: 'POST',
      body: JSON.stringify({ name, description, color }),
    }),
  updateDomain: (slug: string, payload: { name?: string; description?: string; is_archived?: number }) =>
    req<UserDomain>(`/api/domains/${slug}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  listFolders: (domain_slug?: DomainSlug) =>
    req<DomainFolder[]>(
      domain_slug ? `/api/nodes/folders?domain_slug=${domain_slug}` : '/api/nodes/folders',
    ),
  createFolder: (domain_slug: DomainSlug, folder_name: string, parent_id?: string | null) =>
    req<DomainFolder>('/api/nodes/folders', {
      method: 'POST',
      body: JSON.stringify({ domain_slug, folder_name, parent_id: parent_id || null }),
    }),
  renameFolder: (domain_slug: DomainSlug, old_name: string, new_name: string, folder_id?: string) =>
    req<{ domain_slug: DomainSlug; old_name: string; new_name: string }>('/api/nodes/folders', {
      method: 'PATCH',
      body: JSON.stringify({ domain_slug, old_name, new_name, folder_id }),
    }),
  moveNodeFolder: (node_id: string, folder_name: string) =>
    req<{ id: string; folder_path: string }>(`/api/nodes/${node_id}/folder`, {
      method: 'PATCH',
      body: JSON.stringify({ folder_name }),
    }),
  verifyNode: (node_id: string) =>
    req<{ id: string; needs_verification: number }>(`/api/nodes/${node_id}/verify`, {
      method: 'POST',
    }),
  summarizeFolder: (domain_slug: DomainSlug, folder_path?: string | null) =>
    req<{
      node: CrystallizedNode;
      source_count: number;
      sections_count: number;
      target_folder: string;
    }>('/api/nodes/summarize-folder', {
      method: 'POST',
      body: JSON.stringify({ domain_slug, folder_path: folder_path || null }),
    }),
  getSchemaStatus: (domain_slug: DomainSlug) =>
    req<SchemaEvolutionStatus>(`/api/architect/schema-status/${domain_slug}`),
  previewSchemaEvolution: (
    domain_slug: DomainSlug,
    custom_fields?: CustomSchemaField[],
    evolution_goal?: string,
  ) =>
    req<{ proposal_id: string; rationale: string }>('/api/architect/evolve-schema/preview', {
      method: 'POST',
      body: JSON.stringify({ domain_slug, custom_fields, evolution_goal }),
    }),
};
