import { StringHelpers } from '../string-helpers';

/** The icon of the build menu's "All" tab, which is no category of the game's. */
export const ALL_CATEGORIES_ICON = 'icon_category_base';

// Categories for the build tool (exported from the game)
export class BuildMenuCategory {
  category: number = 0;
  categoryName: string = '';
  categoryShowName: string = '';
  categoryIcon: string = '';
  /** The icon as the export ships it (230-300 px). */
  categoryIconUrl: string = '';
  /** The icon at the size a tab shows it (app/api/batch/icon-thumbnails.ts). */
  categoryThumbUrl: string = '';

  public importFrom(original: BuildMenuCategory) {
    this.category = original.category;
    this.categoryName = original.categoryName;
    this.categoryShowName = original.categoryShowName;
    this.categoryIcon = original.categoryIcon;
    this.categoryIconUrl = StringHelpers.createUrl(this.categoryIcon, true);
    this.categoryThumbUrl = StringHelpers.categoryThumbUrl(this.categoryIcon);
  }

  // Static
  public static allCategories: BuildMenuCategory;
  public static buildMenuCategories: BuildMenuCategory[];
  public static init() {
    BuildMenuCategory.buildMenuCategories = [];

    BuildMenuCategory.allCategories = new BuildMenuCategory();
    BuildMenuCategory.allCategories.category = -1;
    BuildMenuCategory.allCategories.categoryName = 'All';
    BuildMenuCategory.allCategories.categoryIcon = ALL_CATEGORIES_ICON;
    BuildMenuCategory.allCategories.categoryIconUrl = StringHelpers.createUrl(
      BuildMenuCategory.allCategories.categoryIcon,
      true
    );
    BuildMenuCategory.allCategories.categoryThumbUrl = StringHelpers.categoryThumbUrl(
      BuildMenuCategory.allCategories.categoryIcon
    );
  }

  public static getCategory(category: number): BuildMenuCategory {
    if (BuildMenuCategory.buildMenuCategories != null)
      for (let buildCategory of BuildMenuCategory.buildMenuCategories)
        if (buildCategory.category == category) return buildCategory;

    throw new Error('BuildMenuCategory.getCategory : Category not found');
  }

  public static load(buildMenuCategories: BuildMenuCategory[]) {
    for (let original of buildMenuCategories) {
      let newBuildMenuCategory = new BuildMenuCategory();
      newBuildMenuCategory.importFrom(original);

      BuildMenuCategory.buildMenuCategories.push(newBuildMenuCategory);
    }
  }
}

// Buildings for the build tool (exported from the game)
export class BuildMenuItem {
  category: number = 0;
  buildingId: string = '';
  // The game's subcategory id ("ladders", "tiles", "pumps"), or the site's own
  // "rocketmodules" for the rocket modules, which the game files nowhere. Only
  // unique within a category: "pipes" is under plumbing and ventilation both.
  // A database written before the field existed loads it as "".
  subcategory: string = '';

  public importFrom(original: BuildMenuItem) {
    this.category = original.category;
    this.buildingId = original.buildingId;
    this.subcategory = original.subcategory ?? '';
  }

  // Static
  public static buildMenuItems: BuildMenuItem[];
  public static init() {
    BuildMenuItem.buildMenuItems = [];
  }

  public static load(buildMenuitems: BuildMenuItem[]) {
    for (let original of buildMenuitems) {
      let newBuildMenuItem = new BuildMenuItem();
      newBuildMenuItem.importFrom(original);

      BuildMenuItem.buildMenuItems.push(newBuildMenuItem);
    }
  }
}
