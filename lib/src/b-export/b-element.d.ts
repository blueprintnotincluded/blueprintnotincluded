import { ElementState } from '../enums/element-state';
import { Overlay } from '../enums/overlay';
export declare const NEUTRONIUM_ELEMENT_ID = "Unobtanium";
export declare const NEUTRONIUM_DISPLAY_COLOR = 921102;
export declare const ELEMENT_DEFAULTS: {
    readonly buildMenuSort: 0;
    readonly lowTemp: 0;
};
export type BElement = Pick<BuildableElement, 'id' | 'name' | 'tag' | 'oreTags' | 'icon' | 'buildMenuSort' | 'state' | 'color' | 'conduitColor' | 'uiColor' | 'maxMass' | 'defaultMass' | 'defaultTemperature' | 'lowTemp' | 'highTemp'>;
export type BElementStored = Partial<BElement> & Pick<BElement, 'id'>;
export declare function packElement(element: BElement): BElementStored;
export declare function unpackElement(stored: BElementStored): BElement;
export declare class BuildableElement {
    id: string;
    name: string;
    tag: number;
    oreTags: string[];
    icon: string;
    buildMenuSort: number;
    state: ElementState;
    color: number;
    conduitColor: number;
    uiColor: number;
    maxMass: number;
    defaultMass: number;
    defaultTemperature: number;
    lowTemp: number;
    highTemp: number;
    iconUrl: string;
    thumbUrl: string;
    importFrom(original: BuildableElement): void;
    get isGas(): boolean;
    get isLiquid(): boolean;
    get isSolid(): boolean;
    hasTag(tag: string): boolean;
    static elements: BuildableElement[];
    static init(): void;
    static load(originals: BElementStored[]): void;
    static getElement(id: string): BuildableElement;
    static getElementById(id: string): BuildableElement | undefined;
    static getElementByTag(tag: number): BuildableElement | undefined;
    static getElementsFromTag(tag: string): BuildableElement[];
    static getElementsFromTags(tags: string[]): BuildableElement[][];
}
export declare const OVERLAY_DIMMED_ALPHA = 0.3;
export declare function elementOwnOverlay(element: BuildableElement): Overlay | null;
export declare function elementItemOverlay(overlay: Overlay): Overlay;
export declare function isElementOverlayPrimary(element: BuildableElement, overlay: Overlay): boolean;
//# sourceMappingURL=b-element.d.ts.map