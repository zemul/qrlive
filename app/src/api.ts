import type { DisplayStatus, GroupStatus } from '../../shared/rules';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(`/admin/api${path}`, {
    credentials: 'same-origin',
    ...rest,
    headers: json !== undefined ? { 'content-type': 'application/json', ...(rest.headers ?? {}) } : rest.headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? `http_${res.status}`);
  return data as T;
}

export interface Stats {
  today: number;
  week: number;
  total: number;
  fetches_today: number;
  fetches_week: number;
  fetches_total: number;
}

export interface Group {
  id: number;
  name: string;
  status: GroupStatus;
  display_status: DisplayStatus;
  position: number;
  url: string | null;
  qr_image_id: number | null;
  qr_source: 'image' | 'link' | null;
  uploaded_at: number | null;
  expires_at: number | null;
  stats: Stats;
}

export interface Link {
  id: number;
  slug: string;
  name: string;
  current_group_id: number | null;
  stats: Stats;
  groups: Group[];
}

export interface Overview {
  now: number;
  links: Link[];
}

export interface Token {
  id: number;
  name: string;
  scope: 'read' | 'write';
  prefix: string;
  created_at: number;
  last_used_at: number | null;
}

export interface Settings {
  channels: { channel: 'bark' | 'telegram' | 'email'; configured: boolean; enabled: boolean }[];
  timezone: string;
  reminder_hour: number;
  lang: 'zh' | 'en';
  origin: string;
}
