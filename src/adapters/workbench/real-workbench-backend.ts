/**
 * Real desktop/mobile workbench system adapter using platform abstraction seams.
 *
 * Dependencies: application/workbench/ports.ts and platform/* adapters only (no stores/UI).
 * Interacts with: composition-root/workbench-backend-provider.tsx.
 * Why: binds FolderField and text/image pickers to native Tauri dialogs without
 * letting presentation components import Tauri plugins directly.
 */

import type {
    WorkbenchBackendPorts,
    WorkbenchGateStatusPort,
    WorkbenchPickedImage,
} from '@/application/workbench/ports'
import { openNativeFileDialog, saveNativeFileDialog } from '@/platform/native-file-dialog'
import { readNativeTextFile, writeNativeTextFile } from '@/platform/native-file-system'

function decodeImageDataUrl(src: string): Promise<{ width: number; height: number }> {
    return new Promise((resolve, reject) => {
        const img = new Image()
        img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
        img.onerror = () => reject(new Error('Failed to load image'))
        img.src = src
    })
}

export function createRealWorkbenchBackend(gateStatus: WorkbenchGateStatusPort): WorkbenchBackendPorts {
    return {
        mode: 'real',
        gateStatus,
        system: {
            async pickFolder(options) {
                const selected = await openNativeFileDialog({
                    directory: true,
                    multiple: false,
                    title: options?.title ?? '폴더 선택',
                    defaultPath: options?.defaultPath,
                })
                return typeof selected === 'string' && selected.trim().length > 0 ? selected : null
            },
            async pickImage(): Promise<WorkbenchPickedImage | null> {
                if (typeof document === 'undefined') return null
                return new Promise(resolve => {
                    const input = document.createElement('input')
                    input.type = 'file'
                    input.accept = 'image/png,image/jpeg,image/webp'
                    input.addEventListener('cancel', () => resolve(null))
                    input.addEventListener('change', () => {
                        const file = input.files?.[0]
                        if (!file) {
                            resolve(null)
                            return
                        }
                        const reader = new FileReader()
                        reader.onload = async () => {
                            try {
                                const src = String(reader.result ?? '')
                                const { width, height } = await decodeImageDataUrl(src)
                                resolve({ name: file.name, src, width, height })
                            } catch {
                                resolve(null)
                            }
                        }
                        reader.onerror = () => resolve(null)
                        reader.readAsDataURL(file)
                    })
                    input.click()
                })
            },
            async pickText(accept = '.json,.txt') {
                const extensions = accept
                    .split(',')
                    .map(ext => ext.trim().replace(/^\./, ''))
                    .filter(Boolean)
                const selected = await openNativeFileDialog({
                    multiple: false,
                    filters: extensions.length > 0 ? [{ name: 'Files', extensions }] : undefined,
                })
                if (typeof selected !== 'string') return null
                return readNativeTextFile(selected)
            },
            async saveText(defaultName, content) {
                const filePath = await saveNativeFileDialog({
                    defaultPath: defaultName,
                    filters: [{ name: 'JSON', extensions: ['json'] }],
                })
                if (!filePath) return false
                await writeNativeTextFile(filePath, content)
                return true
            },
        },
    }
}
