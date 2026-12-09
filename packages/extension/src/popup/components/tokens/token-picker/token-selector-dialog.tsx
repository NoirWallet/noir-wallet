import type { ReactNode } from 'react'
import { PageHeader } from '../../common/PageHeader'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../ui/dialog'
import { TokenPicker, type TokenPickerProps } from './index'

export function TokenSelectorContent({
  title = 'Select Token',
  onBack,
  children
}: {
  readonly title?: string
  readonly onBack: () => void
  readonly children: ReactNode
}) {
  return (
    <>
      <DialogTitle className="sr-only">{title}</DialogTitle>
      <PageHeader title={title} showBack onBack={onBack} />
      <div className="flex min-h-0 flex-1 flex-col px-4 pb-2">{children}</div>
    </>
  )
}

type TokenSelectorDialogBase = {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly title?: string
}

type TokenSelectorDialogProps<Row> =
  | (TokenSelectorDialogBase & { readonly children: ReactNode })
  | (TokenSelectorDialogBase & TokenPickerProps<Row> & { readonly leading?: ReactNode })

function hasCustomContent<Row>(
  props: TokenSelectorDialogProps<Row>
): props is TokenSelectorDialogBase & { readonly children: ReactNode } {
  return 'children' in props
}

export function TokenSelectorDialog(
  props: TokenSelectorDialogBase & { readonly children: ReactNode }
): ReactNode
export function TokenSelectorDialog<Row>(
  props: TokenSelectorDialogBase & TokenPickerProps<Row> & { readonly leading?: ReactNode }
): ReactNode
export function TokenSelectorDialog<Row>(props: TokenSelectorDialogProps<Row>) {
  const title = props.title ?? 'Select Token'
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        position="fullscreen"
        scroll="body"
        showCloseButton={false}
        className="gap-0 p-0"
      >
        <DialogDescription className="sr-only">Choose an asset</DialogDescription>
        <TokenSelectorContent title={title} onBack={() => props.onOpenChange(false)}>
          {hasCustomContent(props) ? (
            props.children
          ) : (
            <>
              {props.leading}
              <TokenPicker<Row> {...pickerProps(props)} />
            </>
          )}
        </TokenSelectorContent>
      </DialogContent>
    </Dialog>
  )
}

function pickerProps<Row>(
  props: TokenSelectorDialogBase & TokenPickerProps<Row> & { readonly leading?: ReactNode }
): TokenPickerProps<Row> {
  const {
    open: _open,
    onOpenChange: _onOpenChange,
    title: _title,
    leading: _leading,
    ...picker
  } = props
  return picker
}
