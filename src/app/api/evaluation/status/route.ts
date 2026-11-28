import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth-server";
import { evaluateUserEvaluationAccess } from "@/lib/evaluation-guard";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(req: NextRequest) {
  try {
    const session = getSession(req);
    const { searchParams } = new URL(req.url);
    const userIdParam = searchParams.get("userId");

    if (!userIdParam) {
      return NextResponse.json(
        { error: "User ID wajib disertakan." },
        { status: 400 }
      );
    }

    const userId = parseInt(userIdParam, 10);
    if (isNaN(userId)) {
      return NextResponse.json(
        { error: "User ID tidak valid." },
        { status: 400 }
      );
    }

    if (session && session.role !== "admin" && session.id !== userId) {
      return NextResponse.json(
        { error: "Akses ditolak: Anda hanya dapat memeriksa status evaluasi akun Anda sendiri." },
        { status: 403 }
      );
    }

    const access = await evaluateUserEvaluationAccess(userId);
    const evalRecord = access.evaluationRecord;

    return NextResponse.json(
      {
        success: true,
        isSimulationEnded: access.isSimulationEnded,
        isInitialQuestionnaireCompleted: access.isInitialQuestionnaireCompleted,
        canAccessEvaluation: access.canAccessEvaluation,
        lockReason: access.lockReason,
        isCompleted: access.isAlreadyEvaluated,
        completedAt: access.completedAt,
        evaluation: evalRecord
          ? {
              q1: evalRecord.q1,
              q2: evalRecord.q2,
              q3: evalRecord.q3,
              q4: evalRecord.q4,
              q5: evalRecord.q5,
              q6: evalRecord.q6,
              q7: evalRecord.q7,
              q8: evalRecord.q8,
              q9: evalRecord.q9,
              q10: evalRecord.q10,
            }
          : null,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
          Pragma: "no-cache",
          Expires: "0",
        },
      }
    );
  } catch (error: any) {
    console.error("Error checking evaluation status:", error);
    return NextResponse.json(
      { error: "Gagal memeriksa status evaluasi simulasi." },
      { status: 500 }
    );
  }
}
