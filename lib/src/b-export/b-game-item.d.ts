export type GameItemKind = 'seed' | 'egg' | 'item';
export interface BGameItem {
    id: string;
    name: string;
    kind: GameItemKind;
    plantId?: string;
}
export declare class GameItem implements BGameItem {
    id: string;
    name: string;
    kind: GameItemKind;
    plantId?: string;
    thumbUrl: string;
    importFrom(original: BGameItem): void;
    private static itemsMap;
    static items: GameItem[];
    static init(): void;
    static load(originals: BGameItem[] | null | undefined): void;
    static get(id: string | null | undefined): GameItem | undefined;
}
//# sourceMappingURL=b-game-item.d.ts.map