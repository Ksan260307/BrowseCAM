/** Thin fetch wrapper for the JSON API. */

import type { ServerConfig } from './types';

export interface ApiError {
  error: string;
  message: string;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const text = await response.text();
  const body = text ? (JSON.parse(text) as unknown) : {};
  if (!response.ok) {
    const detail = body as ApiError;
    throw new ApiRequestError(response.status, detail?.error ?? 'http_error', detail?.message ?? response.statusText);
  }
  return body as T;
}

export function fetchConfig(): Promise<ServerConfig> {
  return request<ServerConfig>('/api/config');
}

export function login(passphrase: string): Promise<{ authenticated: boolean }> {
  return request<{ authenticated: boolean }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ passphrase }),
  });
}

export function logout(): Promise<{ authenticated: boolean }> {
  return request<{ authenticated: boolean }>('/api/auth/logout', { method: 'POST' });
}

export function fetchStats(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>('/api/stats');
}
