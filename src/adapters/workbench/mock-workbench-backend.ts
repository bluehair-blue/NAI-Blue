/**
 * Dummy workbench backend adapter for layout/interaction QA in the browser dev server.
 *
 * Dependencies: application/workbench/ports.ts only (never calls NovelAI or Tauri).
 * Interacts with: composition-root/workbench-backend-provider.tsx.
 * Why: lets developers and automated UI tests exercise folder/file/gate UI without
 * touching disk, credentials, or NovelAI endpoints.
 */

import type {
    WorkbenchBackendPorts,
    WorkbenchGateStatusSnapshot,
    WorkbenchPickedImage,
} from '@/application/workbench/ports'

const IDLE_GATE_SNAPSHOT: WorkbenchGateStatusSnapshot = Object.freeze({
    activeRequest: null,
    gateWaiterCount: 0,
    cooldownUntilMs: null,
    cooldownReason: null,
})

function loadImageDimensions(src: string): Promise<{ width: number; height: number }> {
    return new Promise((resolve, reject) => {
        const img = new Image()
        img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
        img.onerror = () => reject(new Error('Failed to decode selected image'))
        img.src = src
    })
}

export function createMockWorkbenchBackend(): WorkbenchBackendPorts {
    return {
        mode: 'mock',
        system: {
            async pickFolder(options) {
                return options?.defaultPath || 'E:\\NAI_Blue_Mock\\Scenes'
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
                                const { width, height } = await loadImageDimensions(src)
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
                if (typeof document === 'undefined') return null
                return new Promise(resolve => {
                    const input = document.createElement('input')
                    input.type = 'file'
                    input.accept = accept
                    input.addEventListener('cancel', () => resolve(null))
                    input.addEventListener('change', () => {
                        const file = input.files?.[0]
                        if (!file) {
                            resolve(null)
                            return
                        }
                        void file.text().then(resolve, () => resolve(null))
                    })
                    input.click()
                })
            },
            async saveText(defaultName, content) {
                if (typeof document === 'undefined') return false
                const blob = new Blob([content], { type: 'application/json' })
                const url = URL.createObjectURL(blob)
                const link = document.createElement('a')
                link.href = url
                link.download = defaultName
                link.click()
                setTimeout(() => URL.revokeObjectURL(url), 1000)
                return true
            },
        },
        gateStatus: {
            getSnapshot: () => IDLE_GATE_SNAPSHOT,
            subscribe: () => () => undefined,
        },
    }
}
