import { db } from "@/db/connect";
import {
  experimentalConfig,
  orderBook,
  predictions,
  respondentBiodata,
  respondentProfiles,
  rounds,
  simulationEvaluations,
} from "@/db/schema";
import { and, eq, gte, inArray } from "drizzle-orm";

export type EvaluationLockReason =
  | "INITIAL_QUESTIONNAIRE_REQUIRED"
  | "SIMULATION_NOT_ENDED"
  | "COMPLETED_PRETEST_AFTER_SIMULATION"
  | "DID_NOT_PARTICIPATE_IN_TRADING"
  | null;

export interface EvaluationAccessResult {
  isSimulationEnded: boolean;
  isInitialQuestionnaireCompleted: boolean;
  hasBiodata: boolean;
  hasProfile: boolean;
  isAlreadyEvaluated: boolean;
  canAccessEvaluation: boolean;
  lockReason: EvaluationLockReason;
  evaluationUnlockedAt: string | null;
  completedAt: Date | null;
  evaluationRecord: typeof simulationEvaluations.$inferSelect | null;
}

const EVAL_CONFIG_KEYS = [
  "evaluation_unlocked",
  "evaluation_unlocked_at",
  "evaluation_cycle_started_at",
  "evaluation_eligible_user_ids",
  "period_0_status",
  "period_1_status",
  "period_2_status",
  "period_3_status",
  "period_3_completed_sessions",
];

/**
 * Helper to atomically upsert a key/value pair into experimental_config.
 */
export async function upsertExperimentalConfig(
  key: string,
  title: string,
  content: string
): Promise<void> {
  const [existing] = await db
    .select({ id: experimentalConfig.id })
    .from(experimentalConfig)
    .where(eq(experimentalConfig.key, key))
    .limit(1);

  if (existing) {
    await db
      .update(experimentalConfig)
      .set({ content, updatedAt: new Date() })
      .where(eq(experimentalConfig.id, existing.id));
  } else {
    await db.insert(experimentalConfig).values({
      key,
      title,
      content,
    });
  }
}

/**
 * Authoritative single-source-of-truth evaluation access check for a respondent.
 * Strictly enforces:
 * 1. Initial questionnaire (biodata + LA & EI profile) must be completed first.
 * 2. Simulation must be unlocked (`evaluation_unlocked === "true"`),
 *    Period 3 Session 4 completed (`completedSessions` includes 3),
 *    and NO period or round currently active/paused.
 * 3. Pre-test must have been completed BEFORE `evaluation_unlocked_at`.
 * 4. User must have participated in the current trading cycle (via tracked active participant set
 *    or having placed orders/predictions in Period >= 1 rounds of this cycle).
 */
export async function evaluateUserEvaluationAccess(
  userId: number
): Promise<EvaluationAccessResult> {
  const [
    configRows,
    activeRoundRows,
    biodataRows,
    profileRows,
    evalRows,
  ] = await Promise.all([
    db
      .select()
      .from(experimentalConfig)
      .where(inArray(experimentalConfig.key, EVAL_CONFIG_KEYS)),
    db
      .select({ id: rounds.id })
      .from(rounds)
      .where(eq(rounds.status, "active"))
      .limit(1),
    db
      .select({ id: respondentBiodata.id })
      .from(respondentBiodata)
      .where(eq(respondentBiodata.userId, userId))
      .limit(1),
    db
      .select({
        isCompleted: respondentProfiles.isCompleted,
        completedAt: respondentProfiles.completedAt,
      })
      .from(respondentProfiles)
      .where(eq(respondentProfiles.userId, userId))
      .limit(1),
    db
      .select()
      .from(simulationEvaluations)
      .where(eq(simulationEvaluations.userId, userId))
      .limit(1),
  ]);

  const configMap: Record<string, string> = {};
  for (const row of configRows) {
    configMap[row.key] = row.content;
  }

  const hasBiodata = biodataRows.length > 0;
  const profile = profileRows[0] || null;
  const hasProfile = Boolean(profile?.isCompleted);
  const isInitialQuestionnaireCompleted = hasBiodata && hasProfile;

  const evalRecord = evalRows[0] || null;
  const isAlreadyEvaluated = Boolean(evalRecord?.isCompleted);

  // Check if simulation is genuinely ended and unlocked
  const isUnlockedFlag = configMap["evaluation_unlocked"] === "true";

  let isPeriod3Session4Done = false;
  if (configMap["period_3_completed_sessions"]) {
    try {
      const completed: unknown = JSON.parse(configMap["period_3_completed_sessions"]);
      if (Array.isArray(completed) && completed.includes(3)) {
        isPeriod3Session4Done = true;
      }
    } catch {
      isPeriod3Session4Done = false;
    }
  }

  const anyPeriodRunningOrPaused = [0, 1, 2, 3].some((p) => {
    const st = configMap[`period_${p}_status`];
    return st === "running" || st === "paused";
  });

  const hasActiveRoundInDb = activeRoundRows.length > 0;

  const isSimulationEnded =
    isUnlockedFlag &&
    isPeriod3Session4Done &&
    !anyPeriodRunningOrPaused &&
    !hasActiveRoundInDb;

  const evaluationUnlockedAtStr = configMap["evaluation_unlocked_at"] || null;
  const evaluationUnlockedAtDate = evaluationUnlockedAtStr
    ? new Date(evaluationUnlockedAtStr)
    : null;
  const validUnlockedAt =
    evaluationUnlockedAtDate && !isNaN(evaluationUnlockedAtDate.getTime())
      ? evaluationUnlockedAtDate
      : null;

  // Already submitted evaluation -> allowed to view summary (API submit still blocks duplicate)
  if (isAlreadyEvaluated) {
    return {
      isSimulationEnded,
      isInitialQuestionnaireCompleted,
      hasBiodata,
      hasProfile,
      isAlreadyEvaluated: true,
      canAccessEvaluation: true,
      lockReason: null,
      evaluationUnlockedAt: evaluationUnlockedAtStr,
      completedAt: evalRecord?.completedAt || null,
      evaluationRecord: evalRecord,
    };
  }

  // Must have completed biodata + initial questionnaire first
  if (!isInitialQuestionnaireCompleted) {
    return {
      isSimulationEnded,
      isInitialQuestionnaireCompleted: false,
      hasBiodata,
      hasProfile,
      isAlreadyEvaluated: false,
      canAccessEvaluation: false,
      lockReason: "INITIAL_QUESTIONNAIRE_REQUIRED",
      evaluationUnlockedAt: evaluationUnlockedAtStr,
      completedAt: null,
      evaluationRecord: null,
    };
  }

  // Simulation must have ended cleanly at Period 3 Session 4
  if (!isSimulationEnded) {
    return {
      isSimulationEnded: false,
      isInitialQuestionnaireCompleted: true,
      hasBiodata,
      hasProfile,
      isAlreadyEvaluated: false,
      canAccessEvaluation: false,
      lockReason: "SIMULATION_NOT_ENDED",
      evaluationUnlockedAt: evaluationUnlockedAtStr,
      completedAt: null,
      evaluationRecord: null,
    };
  }

  // Chronological guard: user could not have completed pre-test AFTER simulation ended
  if (validUnlockedAt && profile?.completedAt) {
    if (profile.completedAt.getTime() > validUnlockedAt.getTime()) {
      return {
        isSimulationEnded: true,
        isInitialQuestionnaireCompleted: true,
        hasBiodata,
        hasProfile,
        isAlreadyEvaluated: false,
        canAccessEvaluation: false,
        lockReason: "COMPLETED_PRETEST_AFTER_SIMULATION",
        evaluationUnlockedAt: evaluationUnlockedAtStr,
        completedAt: null,
        evaluationRecord: null,
      };
    }
  }

  // Participation check: must have participated in the current trading cycle
  let hasParticipated = false;

  if (configMap["evaluation_eligible_user_ids"]) {
    try {
      const eligibleIds: unknown = JSON.parse(configMap["evaluation_eligible_user_ids"]);
      if (Array.isArray(eligibleIds) && eligibleIds.includes(userId)) {
        hasParticipated = true;
      }
    } catch {
      // ignore parse error
    }
  }

  // Fallback DB participation check for the current cycle (orders or predictions in period >= 1 rounds)
  if (!hasParticipated) {
    const cycleStartedStr = configMap["evaluation_cycle_started_at"];
    const cycleStartDate = cycleStartedStr ? new Date(cycleStartedStr) : null;
    const validCycleStart =
      cycleStartDate && !isNaN(cycleStartDate.getTime()) ? cycleStartDate : null;

    if (validCycleStart) {
      const roundCondition = and(
        gte(rounds.period, 1),
        gte(rounds.createdAt, validCycleStart)
      );

      const [predHit, orderHit] = await Promise.all([
        db
          .select({ id: predictions.id })
          .from(predictions)
          .innerJoin(rounds, eq(predictions.roundId, rounds.id))
          .where(and(eq(predictions.userId, userId), roundCondition))
          .limit(1),
        db
          .select({ id: orderBook.id })
          .from(orderBook)
          .innerJoin(rounds, eq(orderBook.roundId, rounds.id))
          .where(and(eq(orderBook.userId, userId), roundCondition))
          .limit(1),
      ]);

      if (predHit.length > 0 || orderHit.length > 0) {
        hasParticipated = true;
      }
    }
  }

  if (!hasParticipated) {
    return {
      isSimulationEnded: true,
      isInitialQuestionnaireCompleted: true,
      hasBiodata,
      hasProfile,
      isAlreadyEvaluated: false,
      canAccessEvaluation: false,
      lockReason: "DID_NOT_PARTICIPATE_IN_TRADING",
      evaluationUnlockedAt: evaluationUnlockedAtStr,
      completedAt: null,
      evaluationRecord: null,
    };
  }

  return {
    isSimulationEnded: true,
    isInitialQuestionnaireCompleted: true,
    hasBiodata,
    hasProfile,
    isAlreadyEvaluated: false,
    canAccessEvaluation: true,
    lockReason: null,
    evaluationUnlockedAt: evaluationUnlockedAtStr,
    completedAt: null,
    evaluationRecord: null,
  };
}
