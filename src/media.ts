import { App, TFile, TFolder } from "obsidian";

export class MediaLibrary {
  constructor(private app: App) {}

  hasExt(file: TFile, exts: string[]): boolean {
    const ext = file.extension.toLowerCase();
    return exts.some((e) => e.toLowerCase().replace(/^\./, "") === ext);
  }

  listAllAudio(exts: string[]): TFile[] {
    return this.app.vault
      .getFiles()
      .filter((f) => this.hasExt(f, exts))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  listFolderAudio(rootFolder: string, exts: string[], includeRootFiles: boolean): {
    subfolders: string[];
    files: TFile[];
  } {
    const cleanRoot = rootFolder.replace(/^\/+|\/+$/g, "");
    const allAudio = this.listAllAudio(exts);

    if (!cleanRoot) {
      const subSet = new Set<string>();
      for (const f of allAudio) {
        const parts = f.path.split("/");
        if (parts.length > 1) subSet.add(parts[0]);
      }
      return {
        subfolders: Array.from(subSet).sort((a, b) => a.localeCompare(b)),
        files: allAudio,
      };
    }

    const prefix = cleanRoot + "/";
    const inRoot = allAudio.filter((f) => f.path.startsWith(prefix));
    const subSet = new Set<string>();
    const files: TFile[] = [];

    for (const f of inRoot) {
      const rel = f.path.slice(prefix.length);
      const slashIdx = rel.indexOf("/");
      if (slashIdx === -1) {
        if (includeRootFiles) files.push(f);
      } else {
        subSet.add(rel.slice(0, slashIdx));
        files.push(f);
      }
    }

    // Also include empty immediate subfolders if they exist
    const rootAbstract = this.app.vault.getAbstractFileByPath(cleanRoot);
    if (rootAbstract instanceof TFolder) {
      for (const child of rootAbstract.children) {
        if (child instanceof TFolder) {
          subSet.add(child.name);
        }
      }
    }

    return {
      subfolders: Array.from(subSet).sort((a, b) => a.localeCompare(b)),
      files,
    };
  }

  getSubfolderForFile(filePath: string, rootFolder: string): string {
    const cleanRoot = rootFolder.replace(/^\/+|\/+$/g, "");
    if (!cleanRoot) {
      const idx = filePath.indexOf("/");
      return idx === -1 ? "" : filePath.slice(0, idx);
    }
    const prefix = cleanRoot + "/";
    if (!filePath.startsWith(prefix)) return "";
    const rel = filePath.slice(prefix.length);
    const idx = rel.indexOf("/");
    return idx === -1 ? "" : rel.slice(0, idx);
  }

  getFile(path: string): TFile | null {
    const f = this.app.vault.getAbstractFileByPath(path);
    return f instanceof TFile ? f : null;
  }

  async readBytes(file: TFile): Promise<ArrayBuffer> {
    return this.app.vault.readBinary(file);
  }
}
