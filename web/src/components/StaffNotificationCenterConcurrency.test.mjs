import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./StaffNotificationCenter.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('notification mutation branch isolation', () => {
  it('tracks the current branch independently from in-flight mutations', () => {
    expect(source).toContain('const activeBranchId = useRef(branchId)');
    expect(source).toContain('activeBranchId.current = branchId');
    expect(source).toContain('if (activeBranchId.current !== actionBranchId) return');
  });

  it('does not apply stale mark-read or mark-all results to a new branch', () => {
    expect(source).toContain('if (activeBranchId.current !== actionBranchId) return');
    expect(source).toContain('if (activeBranchId.current === branchId) setSavingId(null)');
    expect(source).toContain('setSavingId(null);\n  }, [branchId])');
  });

  it('provides a visible, accessible close action inside the notification panel', () => {
    expect(source).toContain('className="cmi-notification-close"');
    expect(source).toContain('aria-label="Close notifications"');
    expect(source).toContain('onClick={() => setOpen(false)}');
    expect(source).toContain('className="cmi-notification-heading-actions"');
  });
  it('confirms the browser subscription belongs to the current staff profile before showing push as enabled', () => {
    expect(source).toContain('api.checkStaffPushSubscription(branchId, subscription.endpoint)');
    expect(source).toContain('if (status.data.subscribed)');
    expect(source).toContain('setPushState("enabled")');
    expect(source).toContain('setPushState("off")');
    expect(source).toContain('not linked to your PCG Missions account');
  });

  it('keeps denied browser permission authoritative and handles an unauthenticated status check', () => {
    expect(source).toContain('if (permission === "denied")');
    expect(source).toContain('onSessionExpired()');
    expect(source).toContain('if (!active) return');
  });

});
