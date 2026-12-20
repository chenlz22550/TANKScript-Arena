import type { AdminCopy } from '../../i18n'
import type { LeaderboardItem } from '../LeaderboardPanel'

export interface DeleteConfirmModalProps {
  copy: AdminCopy
  target: LeaderboardItem
  deleting: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function DeleteConfirmModal({
  copy,
  target,
  deleting,
  onConfirm,
  onCancel,
}: DeleteConfirmModalProps) {
  return (
    <div className="modal-backdrop">
      <div className="result-modal admin-modal delete-confirm-modal panel">
        <button
          type="button"
          className="modal-close"
          disabled={deleting}
          onClick={onCancel}
        >
          ×
        </button>
        <span className="eyebrow danger-eyebrow">{copy.deleteModalEyebrow}</span>
        <h2>{copy.deleteModalTitle}</h2>
        <p>
          {copy.deleteModalDesc
            .replace('{rank}', String(target.rank))
            .replace('{player}', target.playerName)
            .replace('{script}', target.scriptName)}
        </p>
        <div className="modal-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={deleting}
            onClick={onCancel}
          >
            {copy.deleteCancelBtn}
          </button>
          <button
            type="button"
            className="danger-button"
            disabled={deleting}
            onClick={onConfirm}
          >
            {copy.deleteConfirmBtn}
          </button>
        </div>
      </div>
    </div>
  )
}
