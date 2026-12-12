import { Component } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { ASSET_VERSIONS } from "../../../../../lib/src/generated/asset-versions";
import { AssetSrcDirective } from "./asset-src.directive";

@Component({
  template: `
    <img class="bound" [src]="url" alt="" />
    <img class="interpolated" src="{{ url }}" alt="" />
    <img class="literal" [src]="'assets/images/ui/manual/logo.png'" alt="" />
  `,
  imports: [AssetSrcDirective],
})
class HostComponent {
  url: string | null = "assets/images/ui/icon_category_farm.png";
}

describe("AssetSrcDirective", () => {
  let fixture: ComponentFixture<HostComponent>;
  const src = (cls: string) =>
    (
      fixture.nativeElement.querySelector(`img.${cls}`) as HTMLImageElement
    ).getAttribute("src");

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HostComponent],
    }).compileComponents();
    fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
  });

  it("puts the directory version on bound and interpolated art urls", () => {
    const expected = `assets/images/ui/icon_category_farm.png?v=${ASSET_VERSIONS["images"]}`;
    expect(src("bound")).toBe(expected);
    expect(src("interpolated")).toBe(expected);
    expect(src("literal")).toBe(
      `assets/images/ui/manual/logo.png?v=${ASSET_VERSIONS["images"]}`,
    );
  });

  it("follows the binding when the url changes", () => {
    fixture.componentInstance.url = "assets/ui_thumb/Tile.webp";
    fixture.detectChanges();
    expect(src("bound")).toBe(
      `assets/ui_thumb/Tile.webp?v=${ASSET_VERSIONS["ui_thumb"]}`,
    );
  });

  it("passes other urls through untouched", () => {
    for (const url of [
      "/api/blueprints/abc/thumbnail?v=12",
      "data:image/png;base64,AAAA",
      "https://example.com/avatar.jpg",
    ]) {
      fixture.componentInstance.url = url;
      fixture.detectChanges();
      expect(src("bound")).toBe(url);
    }
  });
});
