import { createHash } from "node:crypto";
import { Collection, REST, Routes } from "discord.js";
import type { Command } from "../commands/type";
import { alertPanelCommand } from "../commands/alertPanel";
import { assignmentCommand } from "../commands/assignment";
import { attendanceCommand } from "../commands/attendance";
import { busCommand } from "../commands/bus";
import { clearCommand } from "../commands/clear";
import { inviteLinkCommand } from "../commands/inviteLink";
import { lockCommand } from "../commands/lock";
import { massRoleCommand } from "../commands/massRole";
import { deleteMyDataCommand, myDataCommand } from "../commands/myData";
import { roleAssignCommand } from "../commands/roleAssign";
import { statusCommand } from "../commands/status";
import { todayMealCommand } from "../commands/todayMeal";
import { isFeatureActive, type FeatureConfig } from "../config/features";
import { getLogger } from "../infra/logger";
import { getFeatureConfig } from "./config";

export type CommandCatalog = {
    commandMap: Collection<string, Command>;
    commandBodies: CommandBody[];
};

type CommandBody = ReturnType<Command["data"]["toJSON"]>;

type ComparableCommand = {
    name: string;
    type?: number;
    description?: string;
    options?: unknown;
    default_member_permissions?: string | null;
    dm_permission?: boolean;
    nsfw?: boolean;
    name_localizations?: Record<string, string | null> | null;
    description_localizations?: Record<string, string | null> | null;
    contexts?: number[];
    integration_types?: number[];
};

type RegisterCommandsParams = {
    rest: REST;
    applicationId: string;
    guildId: string;
    desiredCommands: CommandBody[];
    logger?: (message: string) => void;
};

export type RegisterCommandsResult = {
    updated: boolean;
    commandCount: number;
    desiredHash: string;
    remoteHash: string;
};

function pruneUndefined<T>(value: T): T {
    if (Array.isArray(value)) {
        return value.map((item) => pruneUndefined(item)) as T;
    }

    if (!value || typeof value !== "object") {
        return value;
    }

    const output: Record<string, unknown> = {};
    for (const [key, current] of Object.entries(value as Record<string, unknown>)) {
        if (current === undefined) continue;
        output[key] = pruneUndefined(current);
    }

    return output as T;
}

function stableSerialize(value: unknown): string {
    if (value === null || value === undefined) {
        return JSON.stringify(value);
    }

    if (Array.isArray(value)) {
        return `[${value.map((entry) => stableSerialize(entry)).join(",")}]`;
    }

    if (typeof value !== "object") {
        return JSON.stringify(value);
    }

    const objectValue = value as Record<string, unknown>;
    const sortedKeys = Object.keys(objectValue).sort((a, b) => a.localeCompare(b));

    const body = sortedKeys
        .map((key) => `${JSON.stringify(key)}:${stableSerialize(objectValue[key])}`)
        .join(",");

    return `{${body}}`;
}

function buildHashFromComparable(commands: ComparableCommand[]): string {
    const normalized = commands
        .map((command) => pruneUndefined(command))
        .sort((a, b) => {
            const nameOrder = a.name.localeCompare(b.name);
            if (nameOrder !== 0) return nameOrder;
            return (a.type ?? 1) - (b.type ?? 1);
        });

    const serialized = stableSerialize(normalized);
    return createHash("sha256").update(serialized).digest("hex");
}

function toComparable(command: ComparableCommand): ComparableCommand {
    return {
        name: command.name,
        type: command.type,
        description: command.description,
        options: command.options,
        default_member_permissions: command.default_member_permissions,
        dm_permission: command.dm_permission,
        nsfw: command.nsfw,
        name_localizations: command.name_localizations,
        description_localizations: command.description_localizations,
        contexts: command.contexts,
        integration_types: command.integration_types,
    };
}

export function loadCommandCatalog(features: FeatureConfig = getFeatureConfig()): CommandCatalog {
    const commands: Command[] = [
        alertPanelCommand,
        assignmentCommand,
        attendanceCommand,
        clearCommand,
        deleteMyDataCommand,
        inviteLinkCommand,
        lockCommand,
        massRoleCommand,
        myDataCommand,
        roleAssignCommand,
        statusCommand,
        todayMealCommand,
    ];

    // 통학 버스 기능(bus)은 기획 검토 중이므로 플래그가 ON일 때만 명령어 등록
    if (isFeatureActive(features, "bus")) {
        commands.push(busCommand);
    }

    const commandMap = new Collection<string, Command>();
    const commandBodies: CommandBody[] = [];

    for (const command of commands) {
        const commandName = command.data.name;
        if (commandMap.has(commandName)) {
            throw new Error(`중복 명령어 이름이 감지되었습니다: /${commandName}`);
        }
        commandMap.set(commandName, command);
        commandBodies.push(command.data.toJSON());
    }

    commandBodies.sort((a, b) => a.name.localeCompare(b.name));

    return {
        commandMap,
        commandBodies,
    };
}

export async function registerCommandsIfChanged(params: RegisterCommandsParams): Promise<RegisterCommandsResult> {
    const logger = params.logger ?? ((message: string) => getLogger("command-registry").info(message));
    const route = Routes.applicationGuildCommands(params.applicationId, params.guildId);

    const remoteResponse = await params.rest.get(route);
    const remoteCommands = Array.isArray(remoteResponse)
        ? (remoteResponse as ComparableCommand[])
        : [];

    const desiredHash = buildHashFromComparable(
        params.desiredCommands.map((command) => toComparable(command)),
    );
    const remoteHash = buildHashFromComparable(
        remoteCommands.map((command) => toComparable(command)),
    );

    if (desiredHash === remoteHash) {
        logger(
            `[CommandRegistry] 변경 없음: guild=${params.guildId}, count=${params.desiredCommands.length}, hash=${desiredHash.slice(0, 12)}`,
        );
        return {
            updated: false,
            commandCount: params.desiredCommands.length,
            desiredHash,
            remoteHash,
        };
    }

    await params.rest.put(route, { body: params.desiredCommands });
    logger(
        `[CommandRegistry] 등록 완료: guild=${params.guildId}, count=${params.desiredCommands.length}, nextHash=${desiredHash.slice(0, 12)}`,
    );

    return {
        updated: true,
        commandCount: params.desiredCommands.length,
        desiredHash,
        remoteHash,
    };
}
