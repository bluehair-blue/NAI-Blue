import { CheckCircle2, KeyRound } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { runtimeCapabilities } from '@/platform/capabilities'
import { useAuthStore, type ApiSlot } from '@/stores/auth-store'

function resolvePrimaryDisplaySlot(token1: string | null, token2: string | null): ApiSlot {
    if (!token1 && token2) return 2
    return 1
}

export function ApiTokenSettingsCard() {
    const { t } = useTranslation()
    const token = useAuthStore(state => state.token)
    const token2 = useAuthStore(state => state.token2)
    const isVerified = useAuthStore(state => state.isVerified)
    const isVerified2 = useAuthStore(state => state.isVerified2)
    const tier = useAuthStore(state => state.tier)
    const tier2 = useAuthStore(state => state.tier2)
    const requestTokenEntry = useAuthStore(state => state.requestTokenEntry)

    // Hide Slot 2 UI cleanly while preserving legacy Slot-2-only accounts seamlessly.
    const activeSlot = resolvePrimaryDisplaySlot(token, token2)
    const activeToken = activeSlot === 2 ? token2 : token
    const activeVerified = activeSlot === 2 ? isVerified2 : isVerified
    const activeTier = activeSlot === 2 ? tier2 : tier

    return (
        <div className="space-y-5 rounded-panel bg-background p-5 sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1.5">
                    <h4 className="flex items-center gap-2 font-semibold">
                        <KeyRound className="h-4 w-4 text-primary" aria-hidden="true" />
                        {t('settingsPage.api.token', 'NovelAI API 토큰')}
                    </h4>
                    <p className="text-xs leading-5 text-muted-foreground">
                        {runtimeCapabilities.novelAiCredentialVault.supported
                            ? t('settingsPage.api.secureStorageDescription', '토큰은 운영체제의 보안 자격 증명 저장소에 보관되어, 앱을 다시 열어도 사용할 수 있습니다.')
                            : t('settingsPage.api.sessionStorageDescription', '이 환경에서는 토큰이 현재 실행 중인 세션에만 보관됩니다. 앱이나 탭을 닫으면 다시 입력해야 합니다.')}
                    </p>
                </div>
                <Button onClick={requestTokenEntry}>{t('settingsPage.api.manage', '토큰 관리')}</Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-card p-3.5 text-sm">
                <div className="flex items-center gap-2">
                    <span className="font-medium">{t('settingsPage.api.primaryAccount', '연결된 계정')}</span>
                    <span className="text-muted-foreground">
                        {activeToken ? `•••• ${activeToken.slice(-4)}` : t('settingsPage.api.notRegistered', '등록되지 않음')}
                    </span>
                </div>
                {activeToken && (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        {activeVerified && (
                            <span className="inline-flex items-center gap-1 text-success">
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                {t('settingsPage.api.verified', '확인됨')}
                            </span>
                        )}
                        {activeTier && <span>{activeTier}</span>}
                    </div>
                )}
            </div>
        </div>
    )
}
