"use client";

import { useId } from "react";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { canPickFolder } from "@/lib/attachments/save-to-folder";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { resourceServerRef } from "@/stores/file-store";
import { filesDropTarget } from "@/lib/file-drop/files-target";
import { getDroppedFilesAndFolders } from "@/lib/webdav/drop-utils";
import { isInternalDrag } from "@/components/files/file-item-parts";
import { cn } from "@/lib/cn";
import { NavigationRail } from "@/components/layout/navigation-rail";
import { SidebarAppsModal } from "@/components/layout/sidebar-apps-modal";
import { InlineAppView } from "@/components/layout/inline-app-view";
import { AppMain, SkipLink } from "@/components/layout/app-landmarks";
import { FileBrowser } from "@/components/files/file-browser";
import { ImagePreviewModal } from "@/components/files/image-preview-modal";
import { FilePreviewModal } from "@/components/files/file-preview-modal";
import { WopiEditor } from "@/components/files/wopi-editor";
import { UploadConflictDialog } from "@/components/files/upload-conflict-dialog";
import { FileNoPreview } from "@/components/files/file-no-preview";
import { ImportEmlDialog } from "@/components/files/import-eml-dialog";
import { AppTopBannerSlot } from "@/components/plugins/app-top-banner-slot";
import { Loader2, Lock } from "@/components/icons";
import { MvTopBar } from "@/components/layout/mv-top-bar";
import { FilesSkeleton, FilesSkeletonBody } from "@/components/boot-skeleton/files-skeleton";
import { useFilesPage } from "./use-files-page";
import type { FilesAppProps } from "./use-files-shell";

export function FilesApp(props: FilesAppProps = {}) {
  const page = useFilesPage(props);
  const { accounts, cancelUpload, clearSelection, closeAppsModal, closeInlineApp, confirmDialogProps, copyResources, currentPath, cutResources, editFile, error, favorites, filesEnabled, getFileContent, getImageUrl, handleInlineApp, handleManageApps, infoFile, inlineApp, isAuthenticated, isEmbedded, isLoading, isMobile, isOfficeEditable, isPushConnected, logout, migrationProgress, mvShell, previewFile, previewImage, quota, recentFiles, refresh, removeRecentFile, resources, selectedResources, setEditFile, setInfoFile, setPreviewFile, setPreviewImage, setSelection, showAppsModal, skeleton, supportsFiles, t, tShell, tSidebar, toggleFavorite, toggleSelect, uploadProgress, wopiStatus } = page.shell;
  const { refreshIndicator, storeClient } = page.links;
  const { conflictQuestion, handleCreateFolder, handleNavigate, handleUploadFiles, handleUploadFolder } = page.uploads;
  const { canOpenInApp, handleBatchDelete, handleBatchDownload, handleCreateFile, handleDelete, handleDownload, handleDownloadToFolder, handleDownloadZip, handleDuplicate, handleEmptyTrash, handleMoveNode, handleMoveTo, handleOpenInApp, handlePaste, handlePreviewFile, handlePreviewImage, handleRename, handleRestore, handleShowFileInfo, ownClipboard, pasteBlocked } = page.actions;
  const { appActionFor, filesDownloadsOff, handleDeleteNode, handleDownloadNode, handleOpenRecent, handleRenameNode, handleRevealNode, importEml, setImportEml } = page.nodeActions;
  const { accountFolders, canTakeDrops, currentAccountLabel, currentFilesAccountId, dropRootRef, dropUploadRef, filesAccountId, handleSelectAccount, handleShare, handleShared, isAccountPicker, previewNeighbours, previewedView, sharingEnabled } = page.sharing;
  if (!isAuthenticated) {
    return isEmbedded
      ? <FilesSkeletonBody embedded />
      : <FilesSkeleton label={skeleton.label} labels={skeleton.labels} />;
  }

  return (
    <div
      ref={dropRootRef}
      className={cn("flex flex-col overflow-hidden pt-[var(--app-top-inset)]", mvShell ? "bg-[var(--mv-canvas)]" : "bg-background", isEmbedded ? "h-full" : "h-dvh")}
      // Files from outside dropped anywhere on the screen go into the folder in view,
      // as the list itself does (pim-p2-6). The list and a folder's row take theirs first.
      onDrop={(e) => {
        if (e.defaultPrevented || !canTakeDrops || isInternalDrag(e) || !Array.from(e.dataTransfer.types ?? []).includes("Files")) return;
        if (filesDropTarget() === null) return;
        e.preventDefault();
        void getDroppedFilesAndFolders(e.dataTransfer).then(({ files, hasDirectories }) => (
          hasDirectories ? dropUploadRef.current.folder(files) : dropUploadRef.current.files(files)
        ));
      }}
    >
      {!isEmbedded && <SkipLink>{tShell("skip_to_content")}</SkipLink>}
      <AppTopBannerSlot />
      {refreshIndicator}
      {mvShell && (
        <MvTopBar
          showMenuButton={false}
          onManageApps={handleManageApps}
          onInlineApp={handleInlineApp}
          onCloseInlineApp={closeInlineApp}
          activeAppId={inlineApp?.id ?? null}
        />
      )}
      <div data-mv-card={mvShell ? "" : undefined} className={cn("flex flex-1 min-h-0 overflow-hidden", mvShell && "mb-4 mx-4")}>
      {!isMobile && !isEmbedded && !mvShell && (
        <div className="w-14 bg-secondary flex flex-col flex-shrink-0" style={{ borderRight: '1px solid rgba(128, 128, 128, 0.3)' }}>
          <NavigationRail
            collapsed
            quota={quota}
            isPushConnected={isPushConnected}
            onLogout={logout}
            onManageApps={handleManageApps}
            onInlineApp={handleInlineApp}
            onCloseInlineApp={closeInlineApp}
            activeAppId={inlineApp?.id ?? null}
          />
        </div>
      )}

      <div className="flex flex-col flex-1 min-w-0">
        {inlineApp && (
          <InlineAppView app={inlineApp} onClose={closeInlineApp} />
        )}
        <div className={cn("flex flex-1 min-h-0", inlineApp && "hidden")}>
          <div className="flex-1 min-w-0 flex flex-col">
            <div className="flex-1 min-h-0 flex flex-col">
              {!filesEnabled ? (
                <AppMain embedded={isEmbedded} heading={tSidebar("files")} className="flex items-center justify-center h-full">
                  <div className="max-w-lg text-center space-y-3 px-4">
                    <Lock className="w-10 h-10 text-amber-600 dark:text-amber-400 mx-auto" />
                    <p className="text-sm font-medium">{t("disabled_title")}</p>
                  </div>
                </AppMain>
              ) : supportsFiles === false ? (
                <AppMain embedded={isEmbedded} heading={tSidebar("files")} className="flex items-center justify-center h-full">
                  <p className="text-sm text-muted-foreground">{t("not_available")}</p>
                </AppMain>
              ) : (
                <FileBrowser
                  currentPath={currentPath}
                  resources={resources}
                  isLoading={isLoading}
                  error={error}
                  selectedResources={selectedResources}
                  uploadProgress={uploadProgress}
                  clipboard={ownClipboard}
                  pasteBlocked={pasteBlocked}
                  onNavigate={handleNavigate}
                  onCreateFolder={handleCreateFolder}
                  onUploadFiles={handleUploadFiles}
                  onUploadFolder={handleUploadFolder}
                  onCancelUpload={cancelUpload}
                  onDelete={handleDelete}
                  onBatchDelete={handleBatchDelete}
                  onRestore={handleRestore}
                  onEmptyTrash={() => void handleEmptyTrash()}
                  onRename={handleRename}
                  onDownload={handleDownload}
                  onBatchDownload={handleBatchDownload}
                  onDownloadZip={handleDownloadZip}
                  onDownloadToFolder={canPickFolder() ? (ids) => void handleDownloadToFolder(ids) : undefined}
                  onRefresh={refresh}
                  onToggleSelect={toggleSelect}
                  onClearSelection={clearSelection}
                  onSetSelection={setSelection}
                  onCut={cutResources}
                  onCopy={copyResources}
                  onPaste={handlePaste}
                  onMoveTo={handleMoveTo}
                  onMoveNode={handleMoveNode}
                  onPreviewImage={handlePreviewImage}
                  onPreviewFile={handlePreviewFile}
                  isOfficeEditable={isOfficeEditable}
                  onEditFile={setEditFile}
                  onCreateFile={handleCreateFile}
                  newFileFormats={wopiStatus?.newExtensions}
                  onDuplicate={handleDuplicate}
                  getImageUrl={getImageUrl}
                  favorites={favorites}
                  recentFiles={recentFiles}
                  onToggleFavorite={toggleFavorite}
                  onOpenRecent={handleOpenRecent}
                  onRenameNode={handleRenameNode}
                  onDeleteNode={handleDeleteNode}
                  onDownloadNode={handleDownloadNode}
                  downloadsOff={filesDownloadsOff}
                  onRevealNode={handleRevealNode}
                  onRemoveRecent={removeRecentFile}
                  accountFolders={accountFolders}
                  onSelectAccount={handleSelectAccount}
                  accountPickerMode={isAccountPicker}
                  accountLabel={currentAccountLabel}
                  client={storeClient}
                  ownAccountId={filesAccountId}
                  sharingEnabled={sharingEnabled}
                  onShare={handleShare}
                  onShowFileInfo={handleShowFileInfo}
                  canOpenInApp={canOpenInApp}
                  onOpenInApp={handleOpenInApp}
                  appActionFor={appActionFor}
                  onShared={handleShared}
                />
              )}
            </div>
          </div>
        </div>

        {isMobile && !isEmbedded && (
          <NavigationRail
            orientation="horizontal"
            onManageApps={handleManageApps}
            onInlineApp={handleInlineApp}
            onCloseInlineApp={closeInlineApp}
            activeAppId={inlineApp?.id ?? null}
          />
        )}
      </div>

      {/* Image preview modal */}
      {previewImage && (
        <ImagePreviewModal
          name={previewImage}
          onClose={() => setPreviewImage(null)}
          onDownload={filesDownloadsOff ? undefined : handleDownload}
          getImageUrl={getImageUrl}
          file={previewedView}
          neighbours={previewNeighbours}
        />
      )}

      {/* File preview modal (text, PDF, audio, video, markdown) */}
      {previewFile && (
        <FilePreviewModal
          name={previewFile}
          onClose={() => setPreviewFile(null)}
          onDownload={() => handleDownload(previewFile)}
          getFileContent={() => getFileContent(previewFile)}
          file={previewedView}
          neighbours={previewNeighbours}
          extraAction={(() => {
            const resource = resources.find((r) => r.name === previewFile);
            const action = resource ? appActionFor(resource) : null;
            return action ? { label: action.label, onClick: action.onRun } : undefined;
          })()}
        />
      )}

      {/* A file with no preview (pim-16) */}
      {infoFile && (() => {
        const resource = resources.find((r) => r.name === infoFile);
        if (!resource) return null;
        return (
          <FileNoPreview
            resource={resource}
            onClose={() => setInfoFile(null)}
            onDownload={filesDownloadsOff ? undefined : () => void handleDownload(infoFile)}
            onOpenInApp={canOpenInApp(resource) ? () => handleOpenInApp(resource) : undefined}
            appAction={appActionFor(resource) ?? undefined}
            neighbours={previewNeighbours}
          />
        );
      })()}

      {/* WOPI document editor overlay (#425) */}
      {editFile && (() => {
        const editResource = resources.find(r => r.name === editFile);
        if (!editResource) return null;
        // A node shared with the user opens in its owner's account, by its
        // own id (#1094).
        const node = resourceServerRef(editResource);
        // The Pro shell may be browsing a login other than the active one.
        const slot = currentFilesAccountId
          ? accounts.find((a) => a.id === currentFilesAccountId)?.cookieSlot
          : undefined;
        return (
          <WopiEditor
            target={{ kind: "file", id: node.id, name: editResource.name }}
            accountId={node.accountId ?? filesAccountId}
            slot={slot}
            closeOnBack
            onClose={() => {
              setEditFile(null);
              // The editor may have saved new content - pick up size/mtime.
              refresh();
            }}
          />
        );
      })()}

      {/* Legacy file migration progress (issue #379) */}
      {migrationProgress && (
        <MigrationOverlay
          title={t("migration_title")}
          description={t("migration_description")}
          current={migrationProgress.current}
          total={migrationProgress.total}
        />
      )}

      <SidebarAppsModal isOpen={showAppsModal} onClose={closeAppsModal} />
      <ConfirmDialog {...confirmDialogProps} />
      <UploadConflictDialog question={conflictQuestion} />
      <ImportEmlDialog file={importEml} onClose={() => setImportEml(null)} />
      </div>
    </div>
  );
}

/**
 * The legacy file migration (#379) blocks the Files app until it is done: a
 * modal with no buttons that holds the focus, so a screen reader reads its
 * title, and a progress bar it can follow.
 */
function MigrationOverlay({ title, description, current, total }: { title: string; description: string; current: number; total: number }) {
  const id = useId();
  const panelRef = useFocusTrap({ isActive: true, restoreFocus: true, initialFocus: () => panelRef.current });
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-description`}
        className="w-[22rem] max-w-[90vw] rounded-lg border border-border bg-background p-6 shadow-xl outline-none"
      >
        <div className="flex items-center gap-3">
          <Loader2 className="w-5 h-5 text-primary animate-spin shrink-0" aria-hidden="true" />
          <div>
            <p id={`${id}-title`} className="text-sm font-medium">{title}</p>
            <p id={`${id}-description`} className="text-xs text-muted-foreground">{description}</p>
          </div>
        </div>
        <div
          role="progressbar"
          aria-labelledby={`${id}-title`}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={current}
          aria-valuetext={`${current} / ${total}`}
          className="mt-4 h-1.5 bg-primary/20 rounded-full overflow-hidden"
        >
          <div
            className="h-full bg-primary rounded-full transition-all duration-300"
            style={{ width: total > 0 ? `${(current / total) * 100}%` : '0%' }}
          />
        </div>
        <p className="mt-2 text-xs text-muted-foreground tabular-nums text-end" aria-hidden="true">
          {current} / {total}
        </p>
      </div>
    </div>
  );
}
