import { useEffect, useState, type ImgHTMLAttributes, type Ref } from 'react'
import { ImageOff } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface SafeThumbImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> {
    readonly src: string | null | undefined
    readonly imgRef?: Ref<HTMLImageElement>
    /** 'compact' omits caption (small strips/list thumbs); 'card' shows subtle icon + label. */
    readonly fallbackSize?: 'compact' | 'card' | 'stage'
    readonly fallbackLabel?: string
    readonly fallbackClassName?: string
}

/**
 * Design-matched image wrapper that replaces native browser broken-image icons / raw filename alt
 * text with an OKLCH surface fallback card when a local or QA-isolated file path cannot be loaded.
 */
export function SafeThumbImage({
    src,
    alt = '',
    imgRef,
    fallbackSize = 'card',
    fallbackLabel = '미리보기 없음',
    fallbackClassName,
    className,
    onError,
    ...rest
}: SafeThumbImageProps) {
    const [failed, setFailed] = useState(false)

    useEffect(() => {
        setFailed(false)
    }, [src])

    if (!src || failed) {
        const iconSize = fallbackSize === 'stage'
            ? 'h-10 w-10'
            : fallbackSize === 'compact'
                ? 'h-3.5 w-3.5'
                : 'h-6 w-6'
        return (
            <div
                role="img"
                aria-label={alt || fallbackLabel}
                data-image-fallback="true"
                className={cn(
                    'nb-img-fallback flex h-full w-full flex-col items-center justify-center gap-1.5 select-none text-muted-foreground',
                    fallbackSize === 'stage' ? 'px-6 py-8' : 'p-2',
                    fallbackClassName,
                )}
            >
                <ImageOff className={cn(iconSize, 'opacity-55 shrink-0')} aria-hidden="true" />
                {fallbackSize !== 'compact' && (
                    <span className={cn(
                        'text-center font-medium leading-tight opacity-75',
                        fallbackSize === 'stage' ? 'text-sm' : 'text-[11px]',
                    )}>
                        {fallbackLabel}
                    </span>
                )}
            </div>
        )
    }

    return (
        <img
            ref={imgRef}
            src={src}
            alt={alt}
            className={className}
            onError={(event) => {
                setFailed(true)
                onError?.(event)
            }}
            {...rest}
        />
    )
}
