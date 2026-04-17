import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Collection, REST, Routes } from "discord.js";
import type { Command } from "../commands/type";

export type CommandRegistrationScope = "global" | "guild";

export type CommandCatalog = {
    commandMap: Collection<string, Command>;
    commandBodies: CommandBody[];
};

type CommandBody = ReturnType<Command["data"]["toJSON"]>;

type CommandModule = Record<string, unknown>;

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
    scope: CommandRegistrationScope;
    desiredCommands: CommandBody[];
    guildId?: string;
    logger?: (message: string) => void;
};

type RemoteCommandShape = {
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

export type RegisterCommandsResult = {
    updated: boolean;
    commandCount: number;
    scope: CommandRegistrationScope;
    desiredHash: string;
    remoteHash: string;
};

function isCommandExport(value: unknown): value is Command {
    if (!value || typeof value !== "object") return false;
    const command = value as Partial<Command>;
    return !!command.data && typeof command.execute === "function";
}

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

function toComparableFromDesired(command: CommandBody): ComparableCommand {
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

function toComparableFromRemote(command: RemoteCommandShape): ComparableCommand {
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

function buildCommandRoute(
    applicationId: string,
    scope: CommandRegistrationScope,
    guildId?: string,
): `/${string}` {
    if (scope === "guild") {
        if (!guildId) {
            throw new Error("Guild 스코프 명령어 등록에는 guildId가 필요합니다.");
        }
        return Routes.applicationGuildCommands(applicationId, guildId);
    }

    return Routes.applicationCommands(applicationId);
}

export function parseBooleanEnv(rawValue: string | undefined): boolean | null {
    if (!rawValue) return null;

    const normalized = rawValue.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "off"].includes(normalized)) return false;
    return null;
}

export function parseCommandScope(rawScope: string | undefined): CommandRegistrationScope | null {
    if (!rawScope) return null;

    const normalized = rawScope.trim().toLowerCase();
    if (normalized === "global" || normalized === "guild") {
        return normalized;
    }

    return null;
}

export function loadCommandCatalog(commandsDir?: string): CommandCatalog {
    const targetDir = commandsDir ?? path.join(__dirname, "..", "commands");
    const commandFiles = fs
        .readdirSync(targetDir)
        .filter((file) => file.endsWith(".ts") || file.endsWith(".js"))
        .filter((file) => file !== "type.ts" && file !== "type.js")
        .sort((a, b) => a.localeCompare(b));

    const commandMap = new Collection<string, Command>();
    const commandBodies: CommandBody[] = [];

    for (const file of commandFiles) {
        const modulePath = path.join(targetDir, file);
        const loaded = require(modulePath) as CommandModule;

        for (const exportedValue of Object.values(loaded)) {
            if (!isCommandExport(exportedValue)) {
                continue;
            }

            const commandName = exportedValue.data.name;
            if (commandMap.has(commandName)) {
                throw new Error(`중복 명령어 이름이 감지되었습니다: /${commandName}`);
            }

            commandMap.set(commandName, exportedValue);
            commandBodies.push(exportedValue.data.toJSON());
        }
    }

    commandBodies.sort((a, b) => a.name.localeCompare(b.name));

    return {
        commandMap,
        commandBodies,
    };
}

export async function registerCommandsIfChanged(params: RegisterCommandsParams): Promise<RegisterCommandsResult> {
    const logger = params.logger ?? ((message: string) => console.log(message));
    const route = buildCommandRoute(params.applicationId, params.scope, params.guildId);

    const remoteResponse = await params.rest.get(route);
    const remoteCommands = Array.isArray(remoteResponse)
        ? (remoteResponse as RemoteCommandShape[])
        : [];

    const desiredHash = buildHashFromComparable(
        params.desiredCommands.map((command) => toComparableFromDesired(command)),
    );
    const remoteHash = buildHashFromComparable(
        remoteCommands.map((command) => toComparableFromRemote(command)),
    );

    if (desiredHash === remoteHash) {
        logger(
            `[CommandRegistry] 변경 없음: scope=${params.scope}, count=${params.desiredCommands.length}, hash=${desiredHash.slice(0, 12)}`,
        );
        return {
            updated: false,
            commandCount: params.desiredCommands.length,
            scope: params.scope,
            desiredHash,
            remoteHash,
        };
    }

    await params.rest.put(route, { body: params.desiredCommands });
    logger(
        `[CommandRegistry] 등록 완료: scope=${params.scope}, count=${params.desiredCommands.length}, nextHash=${desiredHash.slice(0, 12)}`,
    );

    return {
        updated: true,
        commandCount: params.desiredCommands.length,
        scope: params.scope,
        desiredHash,
        remoteHash,
    };
}
