import { useId } from 'react'
import { FolderInput } from 'lucide-react'
import { SelectField } from '@/components/workbench/SelectField'
import { SwitchControl } from '@/components/workbench/SwitchControl'
import {
    cleanExplicitFileName,
    cleanOutputNamePart,
    describeOutputNaming,
    MAX_SEQUENCE_DIGITS,
    type OutputConflictChoice,
    type OutputNamingMode,
    type SceneOutputSettings,
} from '@/domain/image-output/output-naming'

export interface OutputDestinationView {
    readonly kind: 'scene' | 'single'
    /** Folder the user picked, then the Scene folder when there is one. */
    readonly folderLabel: string
    readonly directory: string
    readonly settings: SceneOutputSettings
}

export interface OutputDestinationSectionProps {
    readonly destination: OutputDestinationView
    readonly onChange: (patch: Partial<Pick<SceneOutputSettings, 'fileName' | 'naming' | 'conflict'>>) => void
    readonly onPickFolder?: () => void
}

/** Where the next images go and how they are named; shared by Scene and single-image editing. */
export function OutputDestinationSection({ destination, onChange, onPickFolder }: OutputDestinationSectionProps) {
    const helpId = useId()
    const { settings, kind } = destination
    const { naming } = settings
    const named = cleanExplicitFileName(settings.fileName) !== ''

    return (
        <section className="nb-settings-card">
            <div className="nb-part-head">
                <span>저장</span>
                {onPickFolder && (
                    <button type="button" className="nb-act min-h-8 px-3 text-xs" onClick={onPickFolder}>
                        <FolderInput className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>폴더 바꾸기</span>
                    </button>
                )}
            </div>
            <div className="nb-output-fields">
                <p className="nb-output-path" title={destination.directory}>
                    <b>{destination.folderLabel}</b>
                    <span>{destination.directory}</span>
                </p>

                <label className="nb-field">
                    <span className="nb-field-label">파일명</span>
                    <input
                        type="text"
                        spellCheck={false}
                        placeholder="비워 두면 자동으로 이름을 붙여요"
                        aria-describedby={helpId}
                        value={settings.fileName}
                        onChange={event => onChange({ fileName: cleanOutputNamePart(event.target.value) })}
                        onBlur={() => onChange({ fileName: cleanExplicitFileName(settings.fileName) })}
                        className="nb-field-input nb-output-name"
                    />
                </label>
                <p id={helpId} className="nb-output-help" role="status">{describeOutputNaming(settings)}</p>

                {named ? (
                    <div className="nb-field">
                        <span className="nb-field-label">같은 이름이 있을 때</span>
                        <SwitchControl<OutputConflictChoice>
                            ariaLabel="같은 이름이 있을 때"
                            className="justify-self-start"
                            value={settings.conflict}
                            onChange={conflict => onChange({ conflict })}
                            options={[
                                { value: 'suffix', label: '번호 붙이기' },
                                { value: 'overwrite', label: '덮어쓰기' },
                            ]}
                        />
                    </div>
                ) : (
                    <>
                        <div className="nb-field">
                            <span className="nb-field-label">{kind === 'scene' ? '이 씬의 자동 이름 규칙' : '자동 이름 규칙'}</span>
                            <SwitchControl<OutputNamingMode>
                                ariaLabel="자동 이름 규칙"
                                className="justify-self-start"
                                value={naming.mode}
                                onChange={mode => onChange({ naming: { ...naming, mode } })}
                                options={[
                                    { value: 'timestamp', label: '생성 시각' },
                                    { value: 'sequence', label: '순번 1, 2, 3' },
                                ]}
                            />
                        </div>
                        {naming.mode === 'sequence' && (
                            <div className="nb-settings-grid">
                                <label className="nb-field">
                                    <span className="nb-field-label">번호 앞에 붙일 글자</span>
                                    <input
                                        type="text"
                                        spellCheck={false}
                                        placeholder="없음"
                                        value={naming.prefix}
                                        onChange={event => onChange({
                                            naming: { ...naming, prefix: cleanOutputNamePart(event.target.value, 60) },
                                        })}
                                        className="nb-field-input nb-output-name"
                                    />
                                </label>
                                <div className="nb-field">
                                    <span className="nb-field-label">자릿수</span>
                                    <SelectField
                                        ariaLabel="자릿수"
                                        value={String(naming.digits)}
                                        onChange={digits => onChange({ naming: { ...naming, digits: Number(digits) } })}
                                        options={Array.from({ length: MAX_SEQUENCE_DIGITS }, (_, index) => ({
                                            value: String(index + 1),
                                            label: '1'.padStart(index + 1, '0'),
                                        }))}
                                    />
                                </div>
                            </div>
                        )}
                    </>
                )}
            </div>
        </section>
    )
}
