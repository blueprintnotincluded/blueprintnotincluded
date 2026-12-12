export type GameItemKind = 'seed' | 'egg' | 'item';
export interface BGameItem {
    id: string;
    name: string;
    kind: GameItemKind;
    plantId?: string;
}
export interface BGameItemsCatalogue {
    seed?: {
        [id: string]: {
            name: string;
            plantId?: string;
        };
    };
    egg?: {
        [id: string]: string;
    };
    item?: {
        [id: string]: string;
    };
}
export declare function packGameItems(items: BGameItem[]): BGameItemsCatalogue;
export declare function unpackGameItems(catalogue: BGameItemsCatalogue | null | undefined): BGameItem[];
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
    static load(catalogue: BGameItemsCatalogue | null | undefined): void;
    static get(id: string | null | undefined): GameItem | undefined;
    static acceptedBy(receptacle: {
        acceptedEntities?: string[];
        acceptsAllItemsExcept?: string[];
    }): string[];
}
//# sourceMappingURL=b-game-item.d.ts.map