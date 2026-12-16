// Lead capture.
//
// Stored in localStorage for now. When a backend lands, swap the two functions
// below for API calls — nothing else in the app touches storage directly.

import type { Audience } from './types';

export interface StoredLead {
  id: string;
  createdAt: string;
  quoteNo: string;
  name: string;
  email: string;
  phone: string;
  zip: string;
  notes: string;
  modelId: string;
  total: number;
  shareLink: string;
  audience: Audience;
  /**
   * Views the customer captured, as small JPEG data URLs. Kept small (about
   * 360px, ~15 KB each) so a few hundred leads still fit in browser storage;
   * the full-size photos go in the quote document itself.
   */
  photos?: string[];
}

const KEY = 'bc.leads.v1';

export function listLeads(): StoredLead[] {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as StoredLead[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLead(lead: Omit<StoredLead, 'id' | 'createdAt'>): StoredLead {
  const record: StoredLead = {
    ...lead,
    id: `l${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`,
    createdAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(KEY, JSON.stringify([record, ...listLeads()].slice(0, 500)));
  } catch {
    // Storage full: try again without the photos before giving up. The quote
    // document is produced either way.
    try {
      localStorage.setItem(KEY, JSON.stringify([{ ...record, photos: undefined }, ...listLeads()].slice(0, 500)));
    } catch {
      // Blocked entirely.
    }
  }
  return record;
}

export function deleteLead(id: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(listLeads().filter((l) => l.id !== id)));
  } catch {
    // Nothing to do.
  }
}

export function leadsToCsv(leads: StoredLead[]): string {
  const cols: Exclude<keyof StoredLead, 'photos'>[] = [
    'createdAt', 'quoteNo', 'name', 'email', 'phone', 'zip', 'modelId', 'total', 'audience', 'notes', 'shareLink',
  ];
  const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [cols.join(','), ...leads.map((l) => cols.map((c) => cell(l[c])).join(','))].join('\r\n');
}
