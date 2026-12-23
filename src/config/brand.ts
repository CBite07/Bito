import { z } from "zod";

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "#RRGGBB 6자리 16진수 색상이어야 합니다.");

export const brandColorsInputSchema = z.object({
    primary: hexColor.optional(),
    success: hexColor.optional(),
    warning: hexColor.optional(),
    danger: hexColor.optional(),
    accent: hexColor.optional(),
    neutral: hexColor.optional(),
}).strict();

export const brandConfigInputSchema = z.object({
    name: z.string().trim().min(1).max(40).optional(),
    communityName: z.string().trim().min(1).max(80).optional(),
    isUnofficial: z.boolean().optional(),
    unofficialDisclaimer: z.string().trim().min(1).max(200).optional(),
    showDisclaimerFooter: z.boolean().optional(),
    contact: z.string().trim().min(1).max(160).optional(),
    colors: brandColorsInputSchema.optional(),
}).strict();

export type BrandConfigInput = z.infer<typeof brandConfigInputSchema>;

export type BrandColors = {
    primary: `#${string}`;
    success: `#${string}`;
    warning: `#${string}`;
    danger: `#${string}`;
    accent: `#${string}`;
    neutral: `#${string}`;
};

export type BrandMessages = {
    startingOrStopping: string;
    guildOnly: string;
    defaultError: string;
    interactionError: string;
    rateLimited: (seconds: number) => string;
    statusTitle: string;
    statusDescription: string;
    unofficialNotice: string;
};

export type BrandConfig = {
    name: string;
    communityName: string;
    isUnofficial: boolean;
    unofficialDisclaimer: string;
    showDisclaimerFooter: boolean;
    contact: string;
    colors: BrandColors;
    messages: BrandMessages;
};

const DEFAULT_COLORS: BrandColors = {
    primary: "#237eff",
    success: "#2ecc71",
    warning: "#e67e22",
    danger: "#e74c3c",
    accent: "#ffc0cb",
    neutral: "#95a5a6",
};

function parseOptionalBool(value: string | undefined): boolean | undefined {
    if (value === undefined) return undefined;
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1" || normalized === "yes") return true;
    if (normalized === "false" || normalized === "0" || normalized === "no") return false;
    return undefined;
}

function resolveColor(
    envValue: string | undefined,
    configValue: string | undefined,
    fallback: `#${string}`,
): `#${string}` {
    const candidate = envValue?.trim() || configValue?.trim();
    if (candidate && /^#[0-9a-fA-F]{6}$/.test(candidate)) {
        return candidate as `#${string}`;
    }
    return fallback;
}

export function resolveBrandConfig(options: {
    configBrand?: BrandConfigInput;
    env?: NodeJS.ProcessEnv;
} = {}): BrandConfig {
    const env = options.env ?? process.env;
    const cfg = options.configBrand ?? {};

    const name = env.BOT_NAME?.trim() || env.BRAND_NAME?.trim() || cfg.name || "바이토";
    const communityName = env.BRAND_COMMUNITY_NAME?.trim() || cfg.communityName || "대림대학교 학생 커뮤니티";
    const isUnofficial = parseOptionalBool(env.BRAND_IS_UNOFFICIAL) ?? cfg.isUnofficial ?? true;
    const unofficialDisclaimer =
        env.BRAND_UNOFFICIAL_DISCLAIMER?.trim() ||
        cfg.unofficialDisclaimer ||
        "비공식 학생 커뮤니티 봇 · 대림대학교 공식 계정이 아닙니다.";
    const showDisclaimerFooter =
        parseOptionalBool(env.BRAND_SHOW_DISCLAIMER_FOOTER) ?? cfg.showDisclaimerFooter ?? true;
    const contact =
        env.BOT_CONTACT?.trim() ||
        cfg.contact ||
        "https://github.com/CBite07/Bito";

    const colors: BrandColors = {
        primary: resolveColor(env.BRAND_COLOR_PRIMARY, cfg.colors?.primary, DEFAULT_COLORS.primary),
        success: resolveColor(env.BRAND_COLOR_SUCCESS, cfg.colors?.success, DEFAULT_COLORS.success),
        warning: resolveColor(env.BRAND_COLOR_WARNING, cfg.colors?.warning, DEFAULT_COLORS.warning),
        danger: resolveColor(env.BRAND_COLOR_DANGER, cfg.colors?.danger, DEFAULT_COLORS.danger),
        accent: resolveColor(env.BRAND_COLOR_ACCENT, cfg.colors?.accent, DEFAULT_COLORS.accent),
        neutral: resolveColor(env.BRAND_COLOR_NEUTRAL, cfg.colors?.neutral, DEFAULT_COLORS.neutral),
    };

    const messages: BrandMessages = {
        startingOrStopping: `${name}가 시작 또는 종료 절차를 진행 중입니다. 잠시 후 다시 시도해주세요.`,
        guildOnly: `${name}는 지정된 커뮤니티 서버에서만 사용할 수 있습니다.`,
        defaultError: "❌ 명령어 처리 중 오류가 발생했습니다.",
        interactionError: "❌ 요청 처리 중 오류가 발생했습니다.",
        rateLimited: (seconds: number) => `⏳ 요청이 너무 빠릅니다. 약 ${seconds}초 후 다시 시도해주세요.`,
        statusTitle: `${name} 운영 상태`,
        statusDescription: `${name}의 운영 상태를 확인합니다. (관리자 전용)`,
        unofficialNotice: isUnofficial ? unofficialDisclaimer : communityName,
    };

    return {
        name,
        communityName,
        isUnofficial,
        unofficialDisclaimer,
        showDisclaimerFooter,
        contact,
        colors,
        messages,
    };
}

export function formatBrandFooter(brand: BrandConfig, detail?: string): string | null {
    const parts: string[] = [];
    if (detail?.trim()) parts.push(detail.trim());
    if (brand.isUnofficial && brand.showDisclaimerFooter) {
        parts.push(brand.unofficialDisclaimer);
    }
    return parts.length > 0 ? parts.join(" · ") : null;
}

export function hexToColorInt(color: `#${string}`): number {
    return Number.parseInt(color.slice(1), 16);
}

/**
 * HTTP User-Agent 헤더는 RFC 9110 / Fetch Headers 제약상 ASCII(ByteString)만 허용된다.
 * 봇 표시 이름(예: "바이토", "대웅이")이 한글이어도 안전한 식별 토큰 + 연락처로 조합한다.
 */
export function buildSafeUserAgent(
    brand: Pick<BrandConfig, "name" | "contact">,
    version = "2.0",
): string {
    const asciiToken = brand.name.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 32) || "DaelimCommunityBot";
    const safeContact = brand.contact.replace(/[^\x21-\x7E]/g, "").trim() || "https://github.com/CBite07/Bito";
    return `${asciiToken}/${version} (+${safeContact})`;
}
