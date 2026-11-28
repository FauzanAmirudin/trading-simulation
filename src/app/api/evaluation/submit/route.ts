import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/connect";
import { simulationEvaluations, users } from "@/db/schema";
import { eq } from "drizzle-orm";
import {
  EVALUATION_QUESTIONS,
  getEvaluationOptionLabel,
} from "@/lib/evaluation-questions";
import { getSession } from "@/lib/auth-server";
import { evaluateUserEvaluationAccess } from "@/lib/evaluation-guard";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST(req: NextRequest) {
  try {
    const session = getSession(req);
    if (!session) {
      return NextResponse.json(
        { error: "Sesi login Anda tidak valid atau telah berakhir. Silakan masuk kembali." },
        { status: 401 }
      );
    }

    if (session.role === "admin") {
      return NextResponse.json(
        { error: "Akun admin tidak dapat mengirimkan kuesioner evaluasi responden." },
        { status: 403 }
      );
    }

    const body = await req.json();
    const { userId, answers } = body;

    if (!userId || !answers || typeof answers !== "object") {
      return NextResponse.json(
        { error: "Data pengiriman evaluasi tidak lengkap." },
        { status: 400 }
      );
    }

    const uId = parseInt(userId, 10);
    if (isNaN(uId)) {
      return NextResponse.json(
        { error: "ID Responden tidak valid." },
        { status: 400 }
      );
    }

    if (session.id !== uId) {
      return NextResponse.json(
        { error: "Akses ditolak: Anda hanya dapat mengirimkan evaluasi untuk akun Anda sendiri." },
        { status: 403 }
      );
    }

    // Verify user exists and is a respondent
    const [user] = await db
      .select({ id: users.id, nama: users.nama, role: users.role })
      .from(users)
      .where(eq(users.id, uId))
      .limit(1);

    if (!user) {
      return NextResponse.json(
        { error: "Responden tidak ditemukan." },
        { status: 404 }
      );
    }

    if (user.role !== "responden") {
      return NextResponse.json(
        { error: "Hanya akun responden yang dapat mengisi evaluasi simulasi." },
        { status: 403 }
      );
    }

    // Enforce strict server-side workflow eligibility guard
    const access = await evaluateUserEvaluationAccess(uId);

    if (access.isAlreadyEvaluated) {
      return NextResponse.json(
        { error: "Evaluasi simulasi Anda sudah tersimpan sebelumnya dan tidak dapat diubah ulang." },
        { status: 409 }
      );
    }

    if (!access.isInitialQuestionnaireCompleted) {
      return NextResponse.json(
        {
          error:
            "Anda wajib menyelesaikan pengisian biodata dan kuesioner awal terlebih dahulu sebelum mengisi evaluasi.",
        },
        { status: 403 }
      );
    }

    if (!access.isSimulationEnded || !access.canAccessEvaluation) {
      const msg =
        access.lockReason === "DID_NOT_PARTICIPATE_IN_TRADING" ||
        access.lockReason === "COMPLETED_PRETEST_AFTER_SIMULATION"
          ? "Akses evaluasi ditolak: Anda belum mengikuti sesi simulasi perdagangan hingga akhir pada siklus berjalan."
          : "Kuesioner evaluasi belum terbuka. Evaluasi hanya dapat diisi setelah sesi trading paling akhir (Periode 3 Sesi 4) selesai.";

      return NextResponse.json({ error: msg, lockReason: access.lockReason }, { status: 403 });
    }

    // Validate that all 10 questions are answered (1..10) with values 1..5
    const missingQuestions: number[] = [];
    const formattedAnswers: Record<
      string,
      { orderNumber: number; questionText: string; score: number; label: string }
    > = {};

    const values: Record<string, number> = {};

    for (const q of EVALUATION_QUESTIONS) {
      const val = answers[q.id] ?? answers[q.orderNumber];
      if (val === undefined || val === null || typeof val !== "number" || val < 1 || val > 5) {
        missingQuestions.push(q.orderNumber);
      } else {
        const score = Math.round(val);
        values[`q${q.orderNumber}`] = score;
        formattedAnswers[String(q.orderNumber)] = {
          orderNumber: q.orderNumber,
          questionText: q.questionText,
          score,
          label: getEvaluationOptionLabel(score),
        };
      }
    }

    if (missingQuestions.length > 0) {
      return NextResponse.json(
        {
          error: `Semua 10 pertanyaan evaluasi wajib diisi! Pertanyaan yang belum diisi: nomor ${missingQuestions.join(", ")}.`,
          missingQuestions,
        },
        { status: 400 }
      );
    }

    // Upsert evaluation record
    const [existing] = await db
      .select({ id: simulationEvaluations.id })
      .from(simulationEvaluations)
      .where(eq(simulationEvaluations.userId, uId))
      .limit(1);

    const now = new Date();

    if (existing) {
      await db
        .update(simulationEvaluations)
        .set({
          q1: values.q1,
          q2: values.q2,
          q3: values.q3,
          q4: values.q4,
          q5: values.q5,
          q6: values.q6,
          q7: values.q7,
          q8: values.q8,
          q9: values.q9,
          q10: values.q10,
          answers: formattedAnswers,
          isCompleted: true,
          completedAt: now,
          updatedAt: now,
        })
        .where(eq(simulationEvaluations.id, existing.id));
    } else {
      await db.insert(simulationEvaluations).values({
        userId: uId,
        q1: values.q1,
        q2: values.q2,
        q3: values.q3,
        q4: values.q4,
        q5: values.q5,
        q6: values.q6,
        q7: values.q7,
        q8: values.q8,
        q9: values.q9,
        q10: values.q10,
        answers: formattedAnswers,
        isCompleted: true,
        completedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }

    return NextResponse.json({
      success: true,
      message: "Evaluasi simulasi perdagangan saham berhasil disimpan.",
    });
  } catch (error: any) {
    console.error("Error submitting simulation evaluation:", error);
    return NextResponse.json(
      { error: "Terjadi kesalahan pada server saat menyimpan evaluasi." },
      { status: 500 }
    );
  }
}
