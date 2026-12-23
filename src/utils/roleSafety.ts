import { PermissionFlagsBits, type PermissionsBitField } from "discord.js";

export const DANGEROUS_ROLE_PERMISSIONS = [
    PermissionFlagsBits.Administrator,
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.ManageGuild,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.BanMembers,
    PermissionFlagsBits.KickMembers,
    PermissionFlagsBits.ModerateMembers,
    PermissionFlagsBits.MentionEveryone,
    PermissionFlagsBits.ManageWebhooks,
] as const;

export type RoleLike = {
    id: string;
    managed: boolean;
    position: number;
    permissions: string | Pick<PermissionsBitField, "has">;
};

function roleHasPermission(
    permissions: RoleLike["permissions"],
    flag: bigint,
): boolean {
    if (typeof permissions === "string") {
        return (BigInt(permissions) & flag) === flag;
    }
    return permissions.has(flag);
}

export function hasDangerousRolePermissions(permissions: RoleLike["permissions"]): boolean {
    return DANGEROUS_ROLE_PERMISSIONS.some((flag) => roleHasPermission(permissions, flag));
}

export function isSafeAssignableRole(
    role: RoleLike,
    context: { guildId: string; botHighestPosition: number },
): boolean {
    if (role.id === context.guildId) return false;
    if (role.managed) return false;
    if (context.botHighestPosition <= role.position) return false;
    if (hasDangerousRolePermissions(role.permissions)) return false;
    return true;
}

export function canActorAssignRole(params: {
    actorIsAdmin: boolean;
    actorHighestPosition: number;
    targetRolePosition: number;
}): boolean {
    if (params.actorIsAdmin) return true;
    return params.actorHighestPosition > params.targetRolePosition;
}
