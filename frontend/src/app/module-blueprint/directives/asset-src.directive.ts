import { Directive, HostBinding, Input } from "@angular/core";
import { versionedAssetUrl } from "../../../../../lib/index";

/**
 * Puts the content version on every bound <img> source that is site or game
 * art: `[src]="item.thumbUrl"` loads `assets/ui_thumb/Foo.webp?v=<hash>`. The
 * server serves such a url immutable for a year, and the hash moves when the
 * art does (lib/src/asset-url.ts), so a redrawn icon is never shown stale.
 *
 * It takes over the `src` binding of any img in a module that imports it,
 * which is the point: a new template binding art gets the version without
 * having to remember it. Other urls (api routes, data: urls) pass through.
 * A static `src="assets/..."` attribute is set before the directive runs and
 * would load the bare url first: bind it instead (`[src]="'assets/...'"`).
 */
@Directive({
  // Unprefixed on purpose: it must match every img that binds a src.
  // eslint-disable-next-line @angular-eslint/directive-selector
  selector: "img[src]",
  standalone: true,
})
export class AssetSrcDirective {
  @HostBinding("src") resolvedSrc: string | null | undefined;

  @Input() set src(value: string | null | undefined) {
    this.resolvedSrc = versionedAssetUrl(value);
  }
}
