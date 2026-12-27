import { NgModule } from "@angular/core";
import { CommonModule, DatePipe } from "@angular/common";
import { FormsModule, ReactiveFormsModule } from "@angular/forms";
import {
  provideHttpClient,
  withInterceptorsFromDi,
} from "@angular/common/http";
import { RouterModule } from "@angular/router";
import { ComponentCanvasComponent } from "src/app/module-blueprint/components/component-canvas/component-canvas.component";
import { ComponentMenuComponent } from "src/app/module-blueprint/components/component-menu/component-menu.component";
import { UserMenuComponent } from "./components/user-menu/user-menu.component";
import { SiteNavComponent } from "./components/site-nav/site-nav.component";
import { ComponentBlueprintParentComponent } from "src/app/module-blueprint/components/component-blueprint-parent/component-blueprint-parent.component";

import { MouseWheelDirective } from "src/app/module-blueprint/directives/mousewheel.directive";
import { DragAndDropDirective } from "src/app/module-blueprint/directives/draganddrop.directive";

import { BrowserAnimationsModule } from "@angular/platform-browser/animations";
import { ButtonModule } from "primeng/button";
import { CardModule } from "primeng/card";
import { ScrollPanelModule } from "primeng/scrollpanel";
import { PopoverModule } from "primeng/popover";
import { MenubarModule } from "primeng/menubar";
import { MenuModule } from "primeng/menu";
import { TabsModule } from "primeng/tabs";
import { DialogModule } from "primeng/dialog";
import { SelectModule } from "primeng/select";
import { AccordionModule } from "primeng/accordion";
import { SliderModule } from "primeng/slider";
import { ToastModule } from "primeng/toast";
import { InputTextModule } from "primeng/inputtext";
import { ColorPickerModule } from "primeng/colorpicker";
import { PasswordModule } from "primeng/password";
import { TooltipModule } from "primeng/tooltip";
import { MessageService } from "primeng/api";
import { PanelModule } from "primeng/panel";
import { CheckboxModule } from "primeng/checkbox";
import { ToggleSwitchModule } from "primeng/toggleswitch";
import { FieldsetModule } from "primeng/fieldset";
import { ListboxModule } from "primeng/listbox";
import { ToggleButtonModule } from "primeng/togglebutton";
import { DrawerModule } from "primeng/drawer";
import { RadioButtonModule } from "primeng/radiobutton";
import { Textarea } from "primeng/textarea";
import { ComponentSideSelectionToolComponent } from "./components/side-bar/selection-tool/selection-tool.component";
import { KeyboardDirective } from "./directives/keyboard.directive";
import { AuthenticationService } from "./services/authentification-service";
import { BlueprintService } from "./services/blueprint-service";
import { ToolService } from "./services/tool-service";
import { NoteEditPanelComponent } from "./components/note-edit-panel/note-edit-panel.component";
import { TerrainEditPanelComponent } from "./components/terrain-edit-panel/terrain-edit-panel.component";
import { HoverCardComponent } from "./components/hover-card/hover-card.component";
import { DigSelectionPanelComponent } from "./components/dig-selection-panel/dig-selection-panel.component";
import { ElementNoteEditorComponent } from "./components/note-edit-panel/element-note-editor/element-note-editor.component";
import { SelectTool } from "./common/tools/select-tool";
import { BuildTool } from "./common/tools/build-tool";
import { ScissorsTool } from "./common/tools/scissors-tool";
import { ComponentSaveDialogComponent } from "./components/dialogs/component-save-dialog/component-save-dialog.component";
import { DialogShareUrlComponent } from "./components/dialogs/dialog-share-url/dialog-share-url.component";
import { DialogImportStringComponent } from "./components/dialogs/dialog-import-string/dialog-import-string.component";
import { ComponentSideBuildToolComponent } from "./components/side-bar/build-tool/build-tool.component";
import { ItemCollectionInfoComponent } from "./components/side-bar/item-collection-info/item-collection-info.component";
import { DialogBrowseComponent } from "./components/dialogs/dialog-browse/dialog-browse.component";
import { DialogExportImagesComponent } from "./components/dialogs/dialog-export-images/dialog-export-images.component";
import { BlueprintNameValidationDirective } from "./directives/blueprint-name-validation.directive";
import { QueuedPreviewDirective } from "./directives/queued-preview.directive";
import { FittedImageDirective } from "./directives/fitted-image.directive";
import { PreviewLightboxComponent } from "./components/preview-lightbox/preview-lightbox.component";
import { AssetSrcDirective } from "./directives/asset-src.directive";
import { TabInkDirective } from "./directives/tab-ink.directive";
import { OverlayMotionDirective } from "./directives/overlay-motion.directive";
import { StarRatingComponent } from "./components/star-rating/star-rating.component";
import { RatingWidgetComponent } from "./components/rating-widget/rating-widget.component";
import { ForkButtonComponent } from "./components/fork-button/fork-button.component";
import { SaveButtonComponent } from "./components/save-button/save-button.component";
import { BlueprintCardComponent } from "./components/blueprint-card/blueprint-card.component";
import { VersionHistoryDialogComponent } from "./components/dialogs/version-history-dialog/version-history-dialog.component";
import { BuildableElementPickerComponent } from "./components/side-bar/buildable-element-picker/buildable-element-picker.component";
import { ReplaceElementComponent } from "./components/side-bar/replace-element/replace-element.component";
import { ElementReport } from "./common/tools/element-report";
import { ElementReportToolComponent } from "./components/side-bar/element-report-tool/element-report-tool.component";
import { UiScreenContainerComponent } from "./components/side-bar/ui-screens/ui-screen-container/ui-screen-container.component";
import { BuildingSettingsComponent } from "./components/side-bar/building-settings/building-settings.component";
import { SingleSliderScreenComponent } from "./components/side-bar/ui-screens/single-slider-screen/single-slider-screen.component";
import { ThresholdSwhitchScreenComponent } from "./components/side-bar/ui-screens/threshold-switch-screen/threshold-switch-screen.component";
import { ActiveRangeScreenComponent } from "./components/side-bar/ui-screens/active-range-screen/active-range-screen.component";
import { DialogAboutComponent } from "./components/dialogs/dialog-about/dialog-about.component";
import { DialogKeybindingsComponent } from "./components/dialogs/dialog-keybindings/dialog-keybindings.component";
import { TemperaturePickerComponent } from "./components/side-bar/temperature-picker/temperature-picker.component";
import { TemperatureScaleComponent } from "./components/side-bar/temperature-scale/temperature-scale.component";
import { ElementIconComponent } from "./components/side-bar/element-icon/element-icon.component";
import { CellElementPickerComponent } from "./components/side-bar/cell-element-picker/cell-element-picker.component";
import { IconChoicePickerComponent } from "./components/side-bar/icon-choice-picker/icon-choice-picker.component";
import { FilterElementSolidPipe } from "./pipes/filter-element-solid.pipe";
import { FilterElementLiquidPipe } from "./pipes/filter-element-liquid.pipe";
import { FilterElementGasPipe } from "./pipes/filter-element-gas.pipe";
import { AddMassUnitPipe } from "./pipes/add-mass-unit.pipe";
import { BitSelectionScreenComponent } from "./components/side-bar/ui-screens/bit-selection-screen/bit-selection-screen.component";
import { PipeContentComponent } from "./components/side-bar/pipe-content/pipe-content.component";
import { LoginPageComponent } from "./components/user-auth/login-page/login-page.component";
import { RegisterPageComponent } from "./components/user-auth/register-page/register-page.component";
import { ForgotPasswordComponent } from "./components/user-auth/forgot-password/forgot-password.component";
import { MagicRequestComponent } from "./components/user-auth/magic-request/magic-request.component";
import { MagicCallbackComponent } from "./components/user-auth/magic-callback/magic-callback.component";
import { ResetPasswordComponent } from "./components/user-auth/reset-password/reset-password.component";
import { VerifyEmailCallbackComponent } from "./components/user-auth/verify-email-callback/verify-email-callback.component";
import { FeedbackDialogComponent } from "./components/dialogs/feedback-dialog/feedback-dialog.component";
import { FeedbackService } from "./services/feedback.service";
import { CommentSectionComponent } from "./components/comment-section/comment-section.component";
import { BlueprintDetailsPageComponent } from "./components/blueprint-details-page/blueprint-details-page.component";
import { CommentService } from "./services/comment.service";
import { TranslationService } from "./services/translation.service";
import { BlueprintVersionService } from "./services/blueprint-version.service";
import { BrowsePageComponent } from "./components/browse-page/browse-page.component";
import { OpenBlueprintBoxComponent } from "./components/open-blueprint-box/open-blueprint-box.component";
import { DialogThemeComponent } from "./components/dialogs/dialog-theme/dialog-theme.component";
import { DialogContentLanguageComponent } from "./components/dialogs/dialog-content-language/dialog-content-language.component";
import { DialogDeleteAccountComponent } from "./components/dialogs/dialog-delete-account/dialog-delete-account.component";
import { ProfilePageComponent } from "./components/profile-page/profile-page.component";
import { DialogFollowListComponent } from "./components/dialogs/dialog-follow-list/dialog-follow-list.component";
import { NotificationBellComponent } from "./components/notification-bell/notification-bell.component";
import { ToolbarButtonComponent } from "./components/toolbar-button/toolbar-button.component";
import { SupportedModsPageComponent } from "./components/supported-mods-page/supported-mods-page.component";
import { PlanningToolComponent } from "./components/side-bar/planning-tool/planning-tool.component";
import { TerrainToolComponent } from "./components/side-bar/terrain-tool/terrain-tool.component";
import { DigToolComponent } from "./components/side-bar/dig-tool/dig-tool.component";
import { BuildMenuComponent } from "./components/build-menu/build-menu.component";

@NgModule({
  declarations: [
    BlueprintNameValidationDirective,
    ComponentCanvasComponent,
    MouseWheelDirective,
    DragAndDropDirective,
    KeyboardDirective,
    UserMenuComponent,
    SiteNavComponent,
    ComponentMenuComponent,
    ComponentBlueprintParentComponent,
    ComponentSaveDialogComponent,
    ComponentSideBuildToolComponent,
    ComponentSideSelectionToolComponent,
    DialogShareUrlComponent,
    DialogImportStringComponent,
    ItemCollectionInfoComponent,
    DialogBrowseComponent,
    DialogExportImagesComponent,
    StarRatingComponent,
    RatingWidgetComponent,
    ForkButtonComponent,
    SaveButtonComponent,
    BlueprintCardComponent,
    VersionHistoryDialogComponent,
    BuildableElementPickerComponent,
    ReplaceElementComponent,
    ElementReportToolComponent,
    UiScreenContainerComponent,
    BuildingSettingsComponent,
    SingleSliderScreenComponent,
    ThresholdSwhitchScreenComponent,
    ActiveRangeScreenComponent,
    DialogAboutComponent,
    DialogKeybindingsComponent,
    TemperaturePickerComponent,
    TemperatureScaleComponent,
    ElementIconComponent,
    CellElementPickerComponent,
    IconChoicePickerComponent,
    FilterElementSolidPipe,
    FilterElementLiquidPipe,
    FilterElementGasPipe,
    AddMassUnitPipe,
    BitSelectionScreenComponent,
    PipeContentComponent,
    LoginPageComponent,
    RegisterPageComponent,
    ForgotPasswordComponent,
    MagicRequestComponent,
    MagicCallbackComponent,
    ResetPasswordComponent,
    VerifyEmailCallbackComponent,
    FeedbackDialogComponent,
    CommentSectionComponent,
    BlueprintDetailsPageComponent,
    BrowsePageComponent,
    OpenBlueprintBoxComponent,
    DialogThemeComponent,
    DialogContentLanguageComponent,
    DialogDeleteAccountComponent,
    ProfilePageComponent,
    DialogFollowListComponent,
    NotificationBellComponent,
    ToolbarButtonComponent,
    NoteEditPanelComponent,
    TerrainEditPanelComponent,
    HoverCardComponent,
    DigSelectionPanelComponent,
    ElementNoteEditorComponent,
    SupportedModsPageComponent,
    PlanningToolComponent,
    TerrainToolComponent,
    DigToolComponent,
    BuildMenuComponent,
  ],
  exports: [ComponentBlueprintParentComponent],
  imports: [
    CommonModule,
    AssetSrcDirective,
    QueuedPreviewDirective,
    FittedImageDirective,
    PreviewLightboxComponent,
    TabInkDirective,
    OverlayMotionDirective,
    RouterModule,
    FormsModule,
    ReactiveFormsModule,
    Textarea,
    PasswordModule,
    ColorPickerModule,
    InputTextModule,
    SliderModule,
    ButtonModule,
    CardModule,
    ScrollPanelModule,
    PopoverModule,
    MenubarModule,
    MenuModule,
    TabsModule,
    DialogModule,
    SelectModule,
    AccordionModule,
    ToastModule,
    TooltipModule,
    PanelModule,
    ToggleSwitchModule,
    CheckboxModule,
    FieldsetModule,
    ListboxModule,
    ToggleButtonModule,
    DrawerModule,
    RadioButtonModule,
    BrowserAnimationsModule,
  ],
  providers: [
    AuthenticationService,
    FeedbackService,
    CommentService,
    TranslationService,
    BlueprintVersionService,
    BlueprintService,
    ToolService,
    SelectTool,
    BuildTool,
    ScissorsTool,
    ElementReport,
    DatePipe,
    MessageService,
    provideHttpClient(withInterceptorsFromDi()),
  ],
})
export class ModuleBlueprintModule {}
