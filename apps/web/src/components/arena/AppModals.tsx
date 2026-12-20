import type { LeagueEntrant } from '@tankscript/engine'
import { GauntletModal } from '../../GauntletModal'
import { LeagueModal } from '../../LeagueModal'
import type { useAdminSession } from '../../hooks/useAdminSession'
import type { useArenaMatch } from '../../hooks/useArenaMatch'
import type { useLeaderboard } from '../../hooks/useLeaderboard'
import type { useSubmissionFlow } from '../../hooks/useSubmissionFlow'
import type { AppCopy, Language } from '../../i18n'
import { ReviewQueueModal } from '../ReviewQueueModal'
import { SlotHistoryModal } from '../SlotHistoryModal'
import { AdminAuthModal } from './AdminAuthModal'
import { ChallengeResultModal } from './ChallengeResultModal'
import { DeleteConfirmModal } from './DeleteConfirmModal'

export interface GauntletTarget {
  code: string
  name: string
  model: string | null
}

export interface AppModalsProps {
  language: Language
  copy: AppCopy
  admin: ReturnType<typeof useAdminSession>
  board: ReturnType<typeof useLeaderboard>
  arena: ReturnType<typeof useArenaMatch>
  submission: ReturnType<typeof useSubmissionFlow>
  gauntletTarget: GauntletTarget | null
  leagueModalOpen: boolean
  reviewModalOpen: boolean
  onCloseAdminModal: () => void
  onCloseGauntlet: () => void
  onCloseLeague: () => void
  onCloseReview: () => void
  onReplayMatch: (red: LeagueEntrant, blue: LeagueEntrant) => void
  onSubmitScore: () => void
  onToast: (message: string) => void
}

export function AppModals({
  language,
  copy,
  admin,
  board,
  arena,
  submission,
  gauntletTarget,
  leagueModalOpen,
  reviewModalOpen,
  onCloseAdminModal,
  onCloseGauntlet,
  onCloseLeague,
  onCloseReview,
  onReplayMatch,
  onSubmitScore,
  onToast,
}: AppModalsProps) {
  return (
    <>
      {admin.adminModalOpen && (
        <AdminAuthModal
          copy={copy.admin}
          passcode={admin.adminInput}
          onPasscodeChange={admin.setAdminInput}
          onSubmit={() => void admin.verifyAdminLogin()}
          onClose={onCloseAdminModal}
        />
      )}

      {board.deleteTarget && admin.isAdmin && (
        <DeleteConfirmModal
          copy={copy.admin}
          target={board.deleteTarget}
          deleting={board.deletingEntry}
          onConfirm={() => void board.confirmDeleteEntry()}
          onCancel={() => board.setDeleteTarget(null)}
        />
      )}

      {gauntletTarget && (
        <GauntletModal
          language={language}
          scriptCode={gauntletTarget.code}
          myName={language === 'zh' ? '我的脚本' : 'My script'}
          myScriptName={gauntletTarget.name}
          myModel={gauntletTarget.model}
          leaderboard={board.leaderboard}
          topN={20}
          onClose={onCloseGauntlet}
          onReplayMatch={onReplayMatch}
        />
      )}

      {leagueModalOpen && admin.isAdmin && (
        <LeagueModal
          language={language}
          onClose={onCloseLeague}
          onLeaderboardUpdated={rows => board.setLeaderboard(rows)}
          onReplayMatch={onReplayMatch}
          onToast={onToast}
        />
      )}

      {reviewModalOpen && admin.isAdmin && (
        <ReviewQueueModal
          language={language}
          onClose={onCloseReview}
          onLeaderboardUpdated={rows => board.setLeaderboard(rows)}
          onPendingCountChange={admin.setPendingReviewCount}
          onReplayMatch={onReplayMatch}
          onToast={onToast}
        />
      )}

      {board.historyItem && (
        <SlotHistoryModal
          language={language}
          item={board.historyItem}
          isAdmin={admin.isAdmin}
          onClose={() => board.setHistoryItem(null)}
          onLeaderboardUpdated={rows => board.setLeaderboard(rows)}
          onReplayMatch={onReplayMatch}
          onToast={onToast}
        />
      )}

      {submission.challengeResult && (
        <ChallengeResultModal
          language={language}
          copy={copy}
          isAdmin={admin.isAdmin}
          challenge={submission.challenge}
          leaderboard={board.leaderboard}
          outcome={arena.outcome}
          tick={arena.tick}
          redBaseHp={arena.redBase.hp}
          ownedRed={arena.owned.red}
          nodeCount={arena.nodes.length}
          appliedRedModel={arena.appliedRedModel}
          appliedRedEffort={arena.appliedRedEffort}
          playerName={submission.playerName}
          contributorName={submission.contributorName}
          submitModelName={submission.submitModelName}
          submitEffort={submission.submitEffort}
          scriptName={submission.scriptName}
          note={submission.note}
          turnstileEnabled={submission.turnstileEnabled}
          turnstileSiteKey={submission.turnstileSiteKey}
          turnstileToken={submission.turnstileToken}
          turnstileResetKey={submission.turnstileResetKey}
          submittingScore={submission.submittingScore}
          onPlayerNameChange={submission.setPlayerName}
          onContributorNameChange={submission.setContributorName}
          onSubmitModelNameChange={submission.setSubmitModelName}
          onSubmitEffortChange={submission.setSubmitEffort}
          onScriptNameChange={submission.setScriptName}
          onNoteChange={submission.setNote}
          onTurnstileTokenChange={submission.setTurnstileToken}
          onClose={() => submission.setChallengeResult(false)}
          onSubmit={onSubmitScore}
        />
      )}
    </>
  )
}
