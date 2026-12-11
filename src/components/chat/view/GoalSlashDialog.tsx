import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { GJC_GOAL_MAX_OBJECTIVE, type GjcGoalOperation, type GjcGoalSnapshot } from '../../../../shared/gjc-goal';
import { Button, Dialog, DialogContent } from '../../../shared/view/ui';

type GoalAction = { operation: Exclude<GjcGoalOperation, 'get'>; objective?: string };

export type GoalSlashDialogProps = {
  open: boolean;
  initialObjective?: string;
  confirmDrop?: boolean;
  sessionAvailable: boolean;
  snapshot?: GjcGoalSnapshot;
  pending: boolean;
  connected: boolean;
  error?: string;
  control: (input: GoalAction) => Promise<unknown>;
  refresh: () => unknown;
  onClose: () => void;
};

export default function GoalSlashDialog({ open, initialObjective = '', confirmDrop = false, sessionAvailable, snapshot, pending, connected, error, control, refresh, onClose }: GoalSlashDialogProps) {
  const { t } = useTranslation('chat');
  const label = (key: string, fallback: string) => t(`goal.${key}`, { defaultValue: fallback });
  const titleId = useId();
  const objectiveId = useId();
  const [objective, setObjective] = useState(initialObjective);
  const [confirmedGoalId, setConfirmedGoalId] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<string>();
  const locked = useRef(false);
  const goal = snapshot?.goal;
  const active = goal?.status === 'active' || goal?.status === 'paused';
  const paused = goal?.status === 'paused' || snapshot?.resumeRequired === true;
  const goalId = goal?.id;
  const confirming = Boolean(active && goalId && confirmedGoalId === goalId);
  const canCreate = snapshot?.goal === null || goal?.status === 'complete';

  useEffect(() => {
    if (!open) return;
    setObjective(initialObjective);
    setFailure(undefined);
  }, [open, initialObjective]);
  useEffect(() => {
    setConfirmedGoalId(open && confirmDrop && active ? goalId : undefined);
  }, [open, confirmDrop, goalId, active]);

  const busy = pending || submitting;
  const disabled = busy || !sessionAvailable || !connected || !snapshot?.supported || !snapshot.canControl;
  const trimmed = objective.trim();
  const valid = trimmed.length > 0 && trimmed.length <= GJC_GOAL_MAX_OBJECTIVE;

  const run = async (input: GoalAction) => {
    if (disabled || locked.current) return;
    if (input.operation === 'create' && (!canCreate || !valid)) return;
    if (input.operation !== 'create' && !active) return;
    if (input.operation === 'drop' && !confirming) return;
    locked.current = true;
    setSubmitting(true);
    setFailure(undefined);
    try {
      await control(input);
      onClose();
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : String(reason));
    } finally {
      locked.current = false;
      setSubmitting(false);
    }
  };

  const status = goal?.status === 'complete' ? label('complete', 'Complete')
    : goal?.status === 'dropped' ? label('cancelled', 'Cancelled')
      : paused ? label('paused', 'Paused') : label('active', 'Active');

  return <Dialog open={open} onOpenChange={next => { if (!next && !locked.current) onClose(); }}>
    <DialogContent aria-labelledby={titleId} wrapperClassName="z-9999" className="max-h-[85vh] w-[calc(100%-2rem)] max-w-sm overflow-y-auto border-border bg-background p-4 text-foreground">
      <h2 id={titleId} className="text-sm font-semibold">{label('title', 'Goal')}</h2>
      <p className="mt-1 text-xs text-muted-foreground">{label('dialogDescription', 'Set an objective or manage the current session goal.')}</p>

      {!sessionAvailable ? <p className="mt-3 text-sm">{label('sessionRequired', 'Open an existing code session to control goals.')}</p>
        : !connected ? <p className="mt-3 text-sm">{label('reconnect', 'Reconnect to control goals.')}</p>
          : !snapshot ? <p role="status" className="mt-3 text-sm text-muted-foreground">{pending ? label('loading', 'Loading goal…') : label('unavailable', 'Goal controls are unavailable for this run or owner.')}</p>
            : !snapshot.supported || !snapshot.canControl ? <p className="mt-3 text-sm text-muted-foreground">{label('unavailable', 'Goal controls are unavailable for this run or owner.')}</p> : null}

      {goal && sessionAvailable && <div className="mt-3 rounded-lg border border-border p-3">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span role="status" className="font-medium">{status}</span>
          <span className="text-muted-foreground">{t('goal.tokens', { value: goal.tokensUsed.toLocaleString(), defaultValue: `${goal.tokensUsed.toLocaleString()} tokens` })}</span>
        </div>
        <p dir="auto" className="mt-2 text-sm break-words whitespace-pre-wrap">{goal.objective}</p>
      </div>}

      {sessionAvailable && canCreate && <form className="mt-3 space-y-2" onSubmit={event => { event.preventDefault(); void run({ operation: 'create', objective: trimmed }); }}>
        <label htmlFor={objectiveId} className="block text-xs font-medium">{label('objective', 'Goal objective')}</label>
        <textarea id={objectiveId} rows={4} maxLength={GJC_GOAL_MAX_OBJECTIVE} value={objective} disabled={disabled} onChange={event => setObjective(event.target.value)} placeholder={label('objectivePlaceholder', 'What should the agent accomplish?')} className="block w-full resize-y rounded-md border border-input bg-background p-2 text-sm placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50" />
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">{objective.length.toLocaleString()} / {GJC_GOAL_MAX_OBJECTIVE.toLocaleString()}</span>
          <Button type="submit" size="sm" disabled={disabled || !valid}>{label('start', 'Start goal')}</Button>
        </div>
      </form>}

      {sessionAvailable && active && <div className="mt-3">
        {confirming ? <div className="space-y-2 rounded-md border border-destructive/40 p-3">
          <p className="text-sm font-medium">{label('confirmDrop', 'Cancel this goal?')}</p>
          <p className="text-xs text-muted-foreground">{label('confirmDropDescription', 'The agent will stop pursuing this objective.')}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setConfirmedGoalId(undefined)}>{label('keepGoal', 'Keep goal')}</Button>
            <Button type="button" size="sm" variant="destructive" disabled={disabled} onClick={() => void run({ operation: 'drop' })}>{label('confirmCancel', 'Confirm cancellation')}</Button>
          </div>
        </div> : <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => void run({ operation: paused ? 'resume' : 'pause' })}>{paused ? label('resume', 'Resume') : label('pause', 'Pause')}</Button>
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => void run({ operation: 'complete' })}>{label('markComplete', 'Mark complete')}</Button>
          <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => setConfirmedGoalId(goalId)}>{label('cancel', 'Cancel goal')}</Button>
        </div>}
      </div>}

      {busy && sessionAvailable && snapshot && <p role="status" className="mt-3 text-xs text-muted-foreground">{label('working', 'Updating goal…')}</p>}
      {(failure || error) && <div role="alert" className="mt-3 text-sm text-destructive">
        <p>{failure || error}</p>
        <Button type="button" size="sm" variant="ghost" disabled={busy || !connected || !sessionAvailable} onClick={() => { setFailure(undefined); void refresh(); }}>{label('refresh', 'Refresh goal')}</Button>
      </div>}
      <div className="mt-4 flex justify-end border-t border-border pt-3">
        <Button type="button" size="sm" variant="ghost" disabled={submitting} onClick={onClose}>{label('close', 'Close')}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
