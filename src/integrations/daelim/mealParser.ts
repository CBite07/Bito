import type { SafeHttpClient } from "../../infra/http/safe-client";
import type {
    ConditionalRequestMeta,
    DailyMealMenu,
    MealProvider,
    ProviderFetchResult,
} from "./types";

export class MealStructureChangedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MealStructureChangedError";
    }
}

export interface TodayMealParser {
    parse(html: string, localDate: string): DailyMealMenu;
}

function decodeHtmlEntities(input: string): string {
    return input
        .replaceAll("&amp;", "&")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&nbsp;", " ");
}

function stripTags(input: string): string {
    return decodeHtmlEntities(input.replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim();
}

/**
 * 표준화된 '오늘의 메뉴' HTML 섹션 파서.
 * - 실제 공식 식단 HTML 구조가 확정·제공되면 전용 구현체를 주입하거나 셀렉터 매핑을 연결한다.
 * - 필수 섹션이 없거나 메뉴 항목이 비어 있으면 MealStructureChangedError를 던져 기존 정상 캐시를 절대 덮어쓰지 않는다.
 */
export class HtmlTodayMealParser implements TodayMealParser {
    private readonly sourceLabel: string;

    constructor(sourceLabel = "daelim-today-menu") {
        this.sourceLabel = sourceLabel;
    }

    parse(html: string, localDate: string): DailyMealMenu {
        if (!html || !html.trim()) {
            throw new MealStructureChangedError("학식 HTML 응답이 비어 있습니다.");
        }

        const sectionMatch = html.match(
            /<section[^>]*data-meal-section=["']today-menu["'][^>]*>([\s\S]*?)<\/section>/i,
        );
        if (!sectionMatch) {
            throw new MealStructureChangedError("HTML 구조 변경 감지: 'today-menu' 필수 섹션을 찾지 못했습니다.");
        }

        const sectionTag = sectionMatch[0];
        const sectionBody = sectionMatch[1];

        if (/data-meal-operating=["']false["']/i.test(sectionTag)) {
            const noticeMatch = sectionBody.match(/<p[^>]*class=["'][^"']*today-menu-notice[^"']*["'][^>]*>([\s\S]*?)<\/p>/i);
            return {
                localDate,
                operating: false,
                sourceLabel: this.sourceLabel,
                notice: noticeMatch ? stripTags(noticeMatch[1]) : "오늘은 '오늘의 메뉴' 코너가 운영되지 않습니다.",
                corners: [],
            };
        }

        const titleMatch = sectionBody.match(/<[^>]*class=["'][^"']*today-menu-title[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i);
        const cornerName = titleMatch ? stripTags(titleMatch[1]) : "오늘의 메뉴";

        const itemMatches = [...sectionBody.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)];
        const items = itemMatches
            .map((match) => stripTags(match[1]))
            .filter((item) => item.length > 0 && item !== "-");

        if (items.length === 0) {
            throw new MealStructureChangedError("HTML 구조 변경 감지: '오늘의 메뉴' 항목 목록이 비어 있습니다.");
        }

        return {
            localDate,
            operating: true,
            sourceLabel: this.sourceLabel,
            corners: [{ name: cornerName, items }],
        };
    }
}

export type HttpMealProviderOptions = {
    /** 반드시 사전 확인된 공식 엔드포인트 URL을 설정으로 주입해야 한다 */
    endpointUrl: string;
    httpClient: SafeHttpClient;
    parser: TodayMealParser;
    adapterName?: string;
};

export class HttpMealProvider implements MealProvider {
    public readonly adapterName: string;
    private readonly endpointUrl: string;
    private readonly httpClient: SafeHttpClient;
    private readonly parser: TodayMealParser;

    constructor(options: HttpMealProviderOptions) {
        if (!options.endpointUrl.trim()) {
            throw new Error("HttpMealProvider requires a verified endpointUrl");
        }
        this.endpointUrl = options.endpointUrl;
        this.httpClient = options.httpClient;
        this.parser = options.parser;
        this.adapterName = options.adapterName ?? "http-today-meal";
    }

    async fetchDailyMeal(
        localDate: string,
        conditional?: ConditionalRequestMeta,
    ): Promise<ProviderFetchResult<DailyMealMenu>> {
        const response = await this.httpClient.getText(this.endpointUrl, {
            etag: conditional?.etag,
            lastModified: conditional?.lastModified,
        });

        if (response.notModified) {
            return {
                notModified: true,
                etag: response.etag,
                lastModified: response.lastModified,
            };
        }

        const menu = this.parser.parse(response.body ?? "", localDate);
        return {
            value: menu,
            etag: response.etag,
            lastModified: response.lastModified,
        };
    }
}
