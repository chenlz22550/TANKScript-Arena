import type { AdminCopy } from '../../i18n'

export interface AdminAuthModalProps {
  copy: AdminCopy
  passcode: string
  onPasscodeChange: (value: string) => void
  onSubmit: () => void
  onClose: () => void
}

export function AdminAuthModal({
  copy,
  passcode,
  onPasscodeChange,
  onSubmit,
  onClose,
}: AdminAuthModalProps) {
  return (
    <div className="modal-backdrop">
      <div className="result-modal admin-modal panel">
        <button type="button" className="modal-close" onClick={onClose}>
          ×
        </button>
        <span className="eyebrow">{copy.modalEyebrow}</span>
        <h2>{copy.modalTitle}</h2>
        <p>{copy.modalDesc}</p>
        <input
          type="password"
          placeholder={copy.passcodePlaceholder}
          value={passcode}
          onChange={event => onPasscodeChange(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') onSubmit()
          }}
          autoFocus
        />
        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={onClose}>
            {copy.cancelBtn}
          </button>
          <button type="button" className="primary-button" onClick={onSubmit}>
            {copy.verifyBtn}
          </button>
        </div>
      </div>
    </div>
  )
}
