export interface Email {
  id: string;
  from: string;
  to: string[];
  cc: string[];
  date: string; // ISO
  subject: string;
  body: string;
  attachments: string[];
}

export interface ProtocolCategory {
  id: string;
  request_no: string;
  label: string;
  definition: string;
  include: string[];
  exclude: string[];
  key_terms: string[];
  date_from: string;
  date_to: string;
}

export interface Protocol {
  categories: ProtocolCategory[];
  hot_indicators: string[];
  global_date_from: string;
  global_date_to: string;
}

export interface Matter {
  name: string;
  counselNames: string[];
  counselDomains: string[];
  hiddenNames: string[];
  requests: string;
  issues: string;
  isSample: boolean;
}

export type Engine = 'ON_DEVICE' | 'IN_CLOUD' | 'RULE' | 'SAVED';

export interface ReviewResult {
  id: string;
  responsive: 'yes' | 'no' | 'unsure';
  categories: string[];
  hot: boolean;
  privileged: boolean;
  atRisk: boolean;
  evidenceQuote: string;
  quoteVerified: boolean;
  privilegeLogLine: string;
  reason: string;
  engines: Engine[];
  needsAttorney: boolean;
  attorneyReason: string;
  spotCheck: boolean;
  /** Sent to the attorney by the keyword safety net, after the model said not responsive. */
  keywordNet?: boolean;
  ms: number;
  error?: string;
}

export interface GoldLabel {
  id: string;
  responsive: boolean;
  categories: string[];
  hot: boolean;
  privileged: boolean;
  at_risk: boolean;
}
