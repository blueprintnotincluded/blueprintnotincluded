/** The icon of the build menu's "All" tab, which is no category of the game's. */
export declare const ALL_CATEGORIES_ICON = "icon_category_base";
export declare class BuildMenuCategory {
    category: number;
    categoryName: string;
    categoryShowName: string;
    categoryIcon: string;
    /** The icon as the export ships it (230-300 px). */
    categoryIconUrl: string;
    /** The icon at the size a tab shows it (app/api/batch/icon-thumbnails.ts). */
    categoryThumbUrl: string;
    importFrom(original: BuildMenuCategory): void;
    static allCategories: BuildMenuCategory;
    static buildMenuCategories: BuildMenuCategory[];
    static init(): void;
    static getCategory(category: number): BuildMenuCategory;
    static load(buildMenuCategories: BuildMenuCategory[]): void;
}
export declare class BuildMenuItem {
    category: number;
    buildingId: string;
    subcategory: string;
    importFrom(original: BuildMenuItem): void;
    static buildMenuItems: BuildMenuItem[];
    static init(): void;
    static load(buildMenuitems: BuildMenuItem[]): void;
}
//# sourceMappingURL=b-build-order.d.ts.map