import cron from "node-cron";
import { loadConfig } from "../utils/config";
import {
    cleanupAssignmentAlerts,
    hasAssignmentAlertRecord,
    saveAssignmentAlertRecord,
    updateAssignmentMessage,
} from "../commands/assignment";
import { Client, EmbedBuilder, TextChannel } from "discord.js";
import { syncAssignmentSequence } from "../utils/db";
import {
    deleteAssignmentBySystemId,
    listAssignmentsForScheduler,
    markAssignmentNotified,
} from "../domains/assignment/repository";
import { enqueueAssignmentSheetSync } from "./assignmentSheetSync";

// 시간 상수 단위 (밀리초)
const ONE_HOUR = 60 * 60 * 1000;
const ONE_DAY = 24 * ONE_HOUR;
const TWO_DAYS = 2 * ONE_DAY;

// 중첩 실행 방지 락 (3단계)
let isRunning = false;
let consecutiveFailures = 0;
const MAX_CONSECUTIVE_FAILURES = 5;

function getNotifyType(notifyLevel: number): "2days" | "1day" | "1hour" | null {
    if (notifyLevel === 1) return "1hour";
    if (notifyLevel === 2) return "1day";
    if (notifyLevel === 3) return "2days";
    return null;
}

export function startAssignmentScheduler(client: Client) {
    cron.schedule("* * * * *", async () => {
        // 중첩 실행 방지 (3단계)
        if (isRunning) {
            console.warn("[Assignment] 이전 스케줄러 실행이 아직 진행 중입니다. 이번 틱을 건너뜁니다.");
            return;
        }

        isRunning = true;
        const tickStart = Date.now();

        try {
            const config = loadConfig();
            const alertChannelId = config.assignment?.alertChannelId;
            const guildIdsToSync = new Set<string>();
            const fetchedAlertChannel = alertChannelId
                ? await client.channels.fetch(alertChannelId).catch(() => null)
                : null;
            const alertChannel =
                fetchedAlertChannel instanceof TextChannel ? fetchedAlertChannel : null;

            if (!alertChannelId) {
                console.warn(
                    "[Assignment] assignment.alertChannelId 설정이 없어 알림 메시지 전송을 건너뜁니다.",
                );
            }

            const tasks = await listAssignmentsForScheduler();

            if (tasks.length === 0) return;

            const now = Date.now();
            let deletedAnyTask = false;

            for (const task of tasks) {
                guildIdsToSync.add(task.guildId);
                const deadlineMs = new Date(task.deadline).getTime();
                const timeLeft = deadlineMs - now;

                // 1. 만료된 과제 삭제
                if (timeLeft <= 0) {
                    await cleanupAssignmentAlerts(client, task.id, task.title);
                    await deleteAssignmentBySystemId(task.id);
                    enqueueAssignmentSheetSync({
                        guildId: task.guildId,
                        assignmentId: task.id,
                        action: "DELETE",
                    });
                    deletedAnyTask = true;
                    guildIdsToSync.add(task.guildId);
                    continue;
                }

                // 알림 보낼 시간 확인
                let notifyLevel = 0;
                let alertString = "";

                if (timeLeft <= ONE_HOUR && !task.notified1Hour) {
                    notifyLevel = 1;
                    alertString = "🔥 과제 마감이 **1시간** 밖에 남지 않았습니다!!! 서두르세요! 🚨";
                } else if (timeLeft <= ONE_DAY && !task.notified1Day) {
                    notifyLevel = 2;
                    alertString = "⏰ 과제 마감이 **하루(24시간)** 남았습니다! 진행 상황을 확인하세요! 📝";
                } else if (timeLeft <= TWO_DAYS && !task.notified2Days) {
                    notifyLevel = 3;
                    alertString = "📅 과제 마감이 **이틀(48시간)** 남았습니다! 과제를 시작하세요! ✨";
                }

                if (notifyLevel > 0 && alertChannel) {
                    const notifyType = getNotifyType(notifyLevel);
                    if (!notifyType) continue;

                    const alreadySent = await hasAssignmentAlertRecord(task.id, notifyType);
                    if (alreadySent) continue;

                    const alertEmbed = new EmbedBuilder()
                        .setColor(
                            notifyLevel === 1 ? 0xff0000 : notifyLevel === 2 ? 0xffa500 : 0xffff00,
                        )
                        .setTitle(`🚨 알림: ${task.title}`)
                        .setDescription(`${alertString}`)
                        .addFields(
                            {
                                name: "📖 과제 내용",
                                value: task.description ?? "없음",
                                inline: false,
                            },
                            {
                                name: "🎒 준비물 내용",
                                value: task.suppliesDesc ?? "없음",
                                inline: false,
                            },
                            {
                                name: "⏰ 마감 시한",
                                value: `<t:${Math.floor(deadlineMs / 1000)}:F>\n남은 시간: <t:${Math.floor(deadlineMs / 1000)}:R>`,
                                inline: false,
                            },
                        )
                        .setTimestamp();

                    const sentMessage = await alertChannel.send({
                        content: "@everyone 🚨 과제 알림입니다!",
                        embeds: [alertEmbed],
                    });
                    await saveAssignmentAlertRecord(
                        task.id,
                        task.guildId,
                        alertChannel.id,
                        sentMessage.id,
                        notifyType,
                    );
                    await markAssignmentNotified(task.id, notifyType);
                }
            }

            if (deletedAnyTask) {
                await syncAssignmentSequence();
            }

            await Promise.allSettled(
                Array.from(guildIdsToSync).map((guildId) =>
                    updateAssignmentMessage(client, guildId, false),
                ),
            );

            const elapsed = Date.now() - tickStart;
            console.log(
                `[Assignment] 스케줄러 처리 완료: ${tasks.length}건 검사, ${guildIdsToSync.size}개 길드 동기화 (${elapsed}ms)`,
            );

            consecutiveFailures = 0; // 성공 시 초기화
        } catch (error) {
            consecutiveFailures++;
            console.error(
                `[Assignment] 스케줄러 실행 중 오류 (연속 실패 ${consecutiveFailures}회):`,
                error,
            );

            if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
                console.error(
                    `[ALERT] Assignment 스케줄러가 ${MAX_CONSECUTIVE_FAILURES}회 연속 실패했습니다.` +
                    " 봇 상태를 확인하세요.",
                );
            }
        } finally {
            isRunning = false;
        }
    });

    console.log("[SYSTEM] Assignment scheduler started.");
}
