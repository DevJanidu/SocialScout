import type { AgentMemoryService } from '../memory/agent-memory';

export type PilotWindowDays = 30 | 50 | 60;

export interface PilotDailyRecord {
  dateKey: string; // YYYY-MM-DD
  dailyQualifiedLeads: number;
  uniqueBusinessesDiscovered: number;
  engagementDrafts: number;
  approvedInteractions: number;
  confirmedInteractions: number;
  businessReplies: number;
  interestedProspects: number;
  meetings: number;
  proposals: number;
  acquiredPayingClients: number;
  attributedRevenueUsd: number;
  timeSavedHours: number;
  aiRequests: number;
  aiTokens: number;
  operationalFailures: number;
}

export interface PilotPeriodSummary {
  windowDays: PilotWindowDays;
  actualCalendarDaysRecorded: number;
  is30DayPilotComplete: boolean;
  pilotStatus: 'not_started' | 'in_progress' | 'completed_30_days';
  totals: Omit<PilotDailyRecord, 'dateKey'>;
  averages: {
    qualifiedLeadsPerDay: number;
    timeSavedHoursPerDay: number;
    tokensPerQualifiedLead: number;
  };
  releaseDecisionReady: boolean;
  releaseDecisionNote: string;
}

const PILOT_AGENT_ID = 'agent_analytics';
const PILOT_RECORDS_KEY = 'internal_pilot_daily_records_v1';

/**
 * Tracks real calendar-day acquisition metrics for the 30 / 50 / 60-day internal
 * production pilot. Never claims the 30-day pilot is complete until 30 distinct
 * real calendar days have been recorded.
 */
export class PilotTrackerService {
  constructor(private readonly memory: AgentMemoryService) {}

  async listDailyRecords(): Promise<PilotDailyRecord[]> {
    const saved = await this.memory.get<PilotDailyRecord[]>(PILOT_AGENT_ID, PILOT_RECORDS_KEY);
    return Array.isArray(saved) ? saved.sort((a, b) => a.dateKey.localeCompare(b.dateKey)) : [];
  }

  async recordDay(entry: PilotDailyRecord): Promise<PilotDailyRecord[]> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.dateKey)) {
      throw new Error(`Invalid pilot dateKey "${entry.dateKey}"; expected YYYY-MM-DD.`);
    }
    const records = await this.listDailyRecords();
    const idx = records.findIndex((r) => r.dateKey === entry.dateKey);
    if (idx >= 0) {
      records[idx] = { ...entry };
    } else {
      records.push({ ...entry });
    }
    records.sort((a, b) => a.dateKey.localeCompare(b.dateKey));
    await this.memory.set(PILOT_AGENT_ID, PILOT_RECORDS_KEY, records);
    return records;
  }

  async getPeriodSummary(windowDays: PilotWindowDays = 30): Promise<PilotPeriodSummary> {
    const all = await this.listDailyRecords();
    const slice = all.slice(-windowDays);
    const actualCalendarDaysRecorded = slice.length;
    const is30DayPilotComplete = all.length >= 30;

    const totals: Omit<PilotDailyRecord, 'dateKey'> = {
      dailyQualifiedLeads: 0,
      uniqueBusinessesDiscovered: 0,
      engagementDrafts: 0,
      approvedInteractions: 0,
      confirmedInteractions: 0,
      businessReplies: 0,
      interestedProspects: 0,
      meetings: 0,
      proposals: 0,
      acquiredPayingClients: 0,
      attributedRevenueUsd: 0,
      timeSavedHours: 0,
      aiRequests: 0,
      aiTokens: 0,
      operationalFailures: 0,
    };

    for (const r of slice) {
      totals.dailyQualifiedLeads += r.dailyQualifiedLeads;
      totals.uniqueBusinessesDiscovered += r.uniqueBusinessesDiscovered;
      totals.engagementDrafts += r.engagementDrafts;
      totals.approvedInteractions += r.approvedInteractions;
      totals.confirmedInteractions += r.confirmedInteractions;
      totals.businessReplies += r.businessReplies;
      totals.interestedProspects += r.interestedProspects;
      totals.meetings += r.meetings;
      totals.proposals += r.proposals;
      totals.acquiredPayingClients += r.acquiredPayingClients;
      totals.attributedRevenueUsd += r.attributedRevenueUsd;
      totals.timeSavedHours += r.timeSavedHours;
      totals.aiRequests += r.aiRequests;
      totals.aiTokens += r.aiTokens;
      totals.operationalFailures += r.operationalFailures;
    }

    const denomDays = Math.max(1, actualCalendarDaysRecorded);
    const pilotStatus: PilotPeriodSummary['pilotStatus'] =
      all.length === 0 ? 'not_started' : is30DayPilotComplete ? 'completed_30_days' : 'in_progress';

    return {
      windowDays,
      actualCalendarDaysRecorded,
      is30DayPilotComplete,
      pilotStatus,
      totals,
      averages: {
        qualifiedLeadsPerDay: Math.round((totals.dailyQualifiedLeads / denomDays) * 100) / 100,
        timeSavedHoursPerDay: Math.round((totals.timeSavedHours / denomDays) * 100) / 100,
        tokensPerQualifiedLead:
          totals.dailyQualifiedLeads > 0
            ? Math.round(totals.aiTokens / totals.dailyQualifiedLeads)
            : 0,
      },
      releaseDecisionReady: is30DayPilotComplete,
      releaseDecisionNote: is30DayPilotComplete
        ? '30 calendar days recorded. Review lead quality, reliability, time saved, and acquisition ROI before commercial SaaS decision.'
        : `Internal pilot requires 30 real calendar days (${all.length}/30 recorded). Commercial SaaS decision is held until observation completes.`,
    };
  }
}
