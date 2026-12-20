import { test, expect, type Locator, type Page } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask, unwrapApiData } from './helpers/auth';

async function tapLocatorCenter(page: Page, locator: Locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  await page.touchscreen.tap(box!.x + box!.width / 2, box!.y + box!.height / 2);
}

async function useMobileDeviceContext(page: Page) {
  await page.route('**/api/auth/context', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        role: 'read-only',
        isLocalhost: false,
        actorType: 'device',
        authMethod: 'device-session',
        deviceSessionId: 'e2e-mobile-session',
        deviceId: 'e2e-phone',
        clientId: 'e2e-mobile-browser',
        clientMode: 'mobile-pwa',
        capabilities: [
          'board:read',
          'workspace:read',
          'task:read',
          'task:write',
          'comment:write',
          'workflow:read',
          'notification:read',
          'notification:receive',
        ],
        permissions: [
          'workspace:read',
          'task:read',
          'task:write',
          'comment:write',
          'workflow:read',
          'work_product:read',
          'agent:read',
          'settings:read',
        ],
      }),
    })
  );
}

test.describe('mobile responsive flows', () => {
  let testTaskId: string | null = null;

  test.beforeEach(async ({ page }) => {
    await bypassAuth(page);
    await useMobileDeviceContext(page);
  });

  test.afterEach(async ({ page }) => {
    if (testTaskId) {
      await deleteTask(page, testTaskId).catch(() => {});
      testTaskId = null;
    }
    await cleanupRoutes(page);
  });

  test('supports board, task detail, comments, approval review, notifications, and pairing setup', async ({
    page,
  }) => {
    // WebKit's first mobile context can consume much of the default budget in
    // fixture setup; keep this deliberately broad end-to-end flow bounded.
    test.setTimeout(45_000);
    const taskTitle = `E2E Mobile Responsive Task ${Date.now()}`;
    const task = await seedTestTask(page, {
      title: taskTitle,
      description: 'Verify phone-sized task review and coordination flows.',
      status: 'todo',
      priority: 'high',
      type: 'code',
      git: {
        repo: 'BradGroux/veritas-kanban',
        branch: 'mobile-responsive-e2e',
        baseBranch: 'main',
        worktreePath: '/tmp/mobile-responsive-e2e',
      },
      verificationSteps: [
        { id: 'mobile-verify', description: 'Mobile responsive e2e passes', checked: false },
      ],
    });
    testTaskId = (task as { id: string }).id;

    await page.goto('/');

    await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mobile notifications' })).toBeVisible();

    const statusSelect = page.getByRole('combobox', {
      name: `Change status for ${taskTitle}`,
    });
    await expect(statusSelect).toBeVisible();
    const statusPersisted = page.waitForResponse((response) => {
      const request = response.request();
      return (
        request.method() === 'POST' &&
        new URL(response.url()).pathname === `/api/tasks/${testTaskId}/move` &&
        response.ok()
      );
    });
    await statusSelect.click();
    await page.getByRole('option', { name: 'Blocked' }).click();
    await statusPersisted;
    await page.reload();
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeVisible();
    await expect(page.getByText(taskTitle).first()).toBeVisible();

    await page.getByText(taskTitle).first().click();
    const detail = page.getByTestId('task-detail-panel');
    await expect(detail).toBeVisible();
    await expect(detail.getByRole('textbox', { name: 'Task title' })).toHaveValue(taskTitle);
    const detailBox = await detail.boundingBox();
    expect(detailBox?.width ?? 0).toBeLessThanOrEqual(page.viewportSize()!.width);

    await detail.getByRole('button', { name: 'Results', exact: true }).click();
    await detail.getByRole('combobox', { name: 'Results section' }).click();
    await page.getByRole('option', { name: 'Review' }).click();
    await detail.getByRole('button', { name: 'Request Changes' }).click();
    await detail.getByPlaceholder('Describe the changes needed...').fill('Mobile review works.');
    await detail.getByRole('button', { name: 'Submit Changes Requested' }).click();
    await expect(
      detail.locator('p:visible', { hasText: 'Mobile review works.' }).first()
    ).toBeVisible();

    await detail.getByRole('button', { name: 'Plan', exact: true }).click();
    await detail.getByRole('combobox', { name: 'Plan section' }).click();
    await page.getByRole('option', { name: 'Details' }).click();
    await detail.getByPlaceholder(/Add a comment/).fill('Mobile comment submitted.');
    await detail.getByRole('button', { name: 'Add Comment' }).click();
    await expect(
      detail.locator('p:visible', { hasText: 'Mobile comment submitted.' }).first()
    ).toBeVisible();

    await detail.getByRole('button', { name: 'Close task workspace' }).click();
    await expect(detail).not.toBeVisible();

    const mobileNotificationsButton = page.getByRole('button', { name: 'Mobile notifications' });
    await tapLocatorCenter(page, mobileNotificationsButton);
    const notifications = page.getByLabel('Notifications', { exact: true });
    await expect(notifications).toBeVisible();
    await expect(notifications.getByRole('heading', { name: 'Needs Attention' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(notifications).not.toBeVisible();

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('veritas:open-diagnostics')));
    await page.getByRole('button', { name: /Remote Server/ }).click();
    await expect(page.getByLabel('Pairing link')).toBeVisible();
  });

  test('renders login controls at a phone viewport', async ({ page }) => {
    await cleanupRoutes(page);
    await page.route('**/api/auth/status', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          needsSetup: false,
          authenticated: false,
          sessionExpiry: null,
          authEnabled: true,
        }),
      })
    );

    await page.goto('/');

    await expect(page.getByPlaceholder('Enter your password')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Login' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Forgot password?' })).toBeVisible();
  });

  test('keeps mobile notifications operable above a conflict toast after task detail closes', async ({
    page,
  }) => {
    const taskTitle = `E2E Mobile Notification Conflict ${Date.now()}`;
    const task = await seedTestTask(page, {
      title: taskTitle,
      description: 'Verify notifications remain touchable while a conflict toast is visible.',
      status: 'todo',
      priority: 'high',
      type: 'code',
    });
    testTaskId = (task as { id: string }).id;

    let returnedConflict = false;
    await page.route(`**/api/tasks/${testTaskId}/move`, async (route) => {
      if (!returnedConflict && route.request().method() === 'POST') {
        returnedConflict = true;
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            success: false,
            error: {
              code: 'CONFLICT',
              message: 'Task revision conflict',
              details: { current: task },
            },
            meta: { timestamp: new Date().toISOString() },
          }),
        });
        return;
      }

      await route.fallback();
    });

    await page.goto('/');

    const statusSelect = page.getByRole('combobox', {
      name: `Change status for ${taskTitle}`,
    });
    await statusSelect.click();
    await page.getByRole('option', { name: 'Blocked' }).click();
    await expect(page.getByText('Move not saved')).toBeVisible();

    await page.getByText(taskTitle).first().click();
    const detail = page.getByTestId('task-detail-panel');
    await expect(detail).toBeVisible();
    await detail.getByRole('button', { name: 'Close task workspace' }).click();
    await expect(detail).not.toBeVisible();

    const mobileNavigation = page.getByRole('navigation', { name: 'Mobile navigation' });
    const notificationViewport = page.locator(
      ".veritas-notifications[data-position='bottom-right']"
    );
    const mobileNotificationsButton = page.getByRole('button', { name: 'Mobile notifications' });
    const [navigationBox, notificationBox] = await Promise.all([
      mobileNavigation.boundingBox(),
      notificationViewport.boundingBox(),
    ]);

    expect(navigationBox).not.toBeNull();
    expect(notificationBox).not.toBeNull();
    expect(notificationBox!.y + notificationBox!.height).toBeLessThanOrEqual(navigationBox!.y);

    await tapLocatorCenter(page, mobileNotificationsButton);
    await expect(page.getByLabel('Notifications', { exact: true })).toBeVisible();
  });
});

async function expectNoPageOverflow(page: Page, width: number) {
  await expect
    .poll(() =>
      page.evaluate(
        (viewportWidth) => [
          window.innerWidth,
          document.documentElement.scrollWidth,
          document.body.scrollWidth,
          document.getElementById('main-content')!.scrollWidth <= viewportWidth,
        ],
        width
      )
    )
    .toEqual([width, width, width, true]);
}

test.describe('mobile board workspace', () => {
  test.use({ locale: 'en-US' });
  const taskIds: string[] = [];

  test.beforeEach(async ({ page }) => {
    await bypassAuth(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
  });

  test.afterEach(async ({ page, context }) => {
    await context.setOffline(false);
    await cleanupRoutes(page);
    for (const id of taskIds.splice(0).reverse()) await deleteTask(page, id);
  });

  async function seed(page: Page, overrides: Record<string, unknown>) {
    const id = String((await seedTestTask(page, overrides)).id);
    taskIds.push(id);
    return id;
  }

  for (const [theme, textSize] of [
    ['light', 16],
    ['dark', 20],
  ] as const) {
    test(`keeps a List row stable when its blocker clears in ${theme} mode at ${textSize}px text`, async ({
      page,
      request,
    }, testInfo) => {
      const api = process.env.API_BASE_URL;
      const profileResponse = await request.get(`${api}/api/identity/profile`);
      expect(profileResponse.ok()).toBe(true);
      const profile = unwrapApiData<{
        user: { id: string; displayName: string };
        workspaces: { workspace: { id: string; createdAt: string } }[];
      }>(await profileResponse.json());
      const { workspace } = profile.workspaces[0];
      const title = 'Confirm delivery';
      const blocker =
        'Wait for the release coordinator to confirm the final delivery address and the revised window for receiving the shipment';
      const next = 'Check the packing list';
      const dueDate = '2020-01-02';
      const blockerId = await seed(page, { title: blocker });
      const taskId = await seed(page, {
        title,
        dueDate,
        assignment: {
          workspaceId: workspace.id,
          workspaceCreatedAt: workspace.createdAt,
          assigneeId: profile.user.id,
        },
        blockedBy: [blockerId],
        subtasks: [
          { id: 'approved', title: 'Approve delivery', completed: true, created: '2020-01-01' },
          { id: 'packing', title: next, completed: false, created: '2020-01-01' },
        ],
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.addInitScript(
        (value) => localStorage.setItem('veritas-kanban-theme', value),
        theme
      );
      await page.goto('/');
      await page.addStyleTag({ content: `:root { font-size: ${textSize}px !important; }` });
      await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', theme);
      await page.getByRole('button', { name: 'List', exact: true }).tap();

      const link = page.getByRole('button', { name: new RegExp(`^${title}`) });
      const row = page.getByRole('listitem').filter({ has: link });
      const date = row.locator('time');
      const widths = [290, 330, 360, 390];
      const blockedHeights: number[] = [];

      async function readRow(width: number) {
        await page.setViewportSize({ width, height: 844 });
        await expectNoPageOverflow(page, width);
        const owner = row.getByText(`Owner ${profile.user.displayName}`, { exact: true });
        await expect(owner).toBeVisible();
        await expect(row.getByText('Checks 1 / 2', { exact: true })).toBeVisible();
        await expect(date).toHaveAttribute('datetime', dueDate);
        await expect(date).toHaveText(/Overdue · Jan 2, 2020/);
        const [rowBox, dateBox, ownerBox] = await Promise.all([
          row.boundingBox(),
          date.boundingBox(),
          owner.boundingBox(),
        ]);
        expect(dateBox!.y + dateBox!.height).toBeLessThan(ownerBox!.y);
        expect(dateBox!.x).toBeGreaterThanOrEqual(rowBox!.x);
        expect(dateBox!.x + dateBox!.width).toBeLessThanOrEqual(rowBox!.x + rowBox!.width);
        expect(await date.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
          true
        );
        return rowBox!.height;
      }

      await expect(link).toHaveAccessibleName(new RegExp(blocker));
      for (const width of widths) blockedHeights.push(await readRow(width));
      await page.setViewportSize({ width: 290, height: 844 });
      const blockedScreenshot = testInfo.outputPath('blocked-290.png');
      await row.screenshot({ path: blockedScreenshot });
      await testInfo.attach('blocked List row at 290px', { path: blockedScreenshot });

      const updated = await request.patch(`${api}/api/tasks/${blockerId}`, {
        data: { status: 'done' },
      });
      expect(updated.ok()).toBe(true);
      await expect(link).toHaveAccessibleName(new RegExp(next), { timeout: 15_000 });
      for (const [index, width] of widths.entries()) {
        expect(
          Math.abs((await readRow(width)) - blockedHeights[index]),
          `${width}px`
        ).toBeLessThanOrEqual(1);
      }
      await page.setViewportSize({ width: 290, height: 844 });
      const unblockedScreenshot = testInfo.outputPath('unblocked-290.png');
      await row.screenshot({ path: unblockedScreenshot });
      await testInfo.attach('unblocked List row at 290px', { path: unblockedScreenshot });
      await link.press('Enter');
      const detail = page.getByRole('region', { name: `Task workspace: ${title}` });
      await detail.getByRole('button', { name: 'Plan', exact: true }).tap();
      await expect(detail.getByRole('checkbox', { name: `Mark subtask ${next}` })).toBeVisible();
      await expect(
        detail.getByRole('checkbox', { name: 'Mark subtask Approve delivery' })
      ).toBeChecked();
      await detail.getByRole('button', { name: 'Close task workspace' }).tap();
      await expect(link).toBeFocused();
      expect(taskId).toBe(await link.getAttribute('data-task-id'));
    });
  }

  test('restores the List and its stage and sort after an interrupted board read', async ({
    page,
    context,
    request,
  }) => {
    const project = 'Phone restoration';
    await seed(page, { title: 'First without dependencies', project });
    const dependency = await seed(page, {
      title: 'Confirm supplier',
      project,
      status: 'in-progress',
    });
    await seed(page, {
      title: 'Dependent delivery',
      project,
      blockedBy: [dependency],
      startingChecks: ['Confirm receiving team'],
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/?project=${encodeURIComponent(project)}`);
    const listLayout = page.getByRole('button', { name: 'List', exact: true });
    await listLayout.tap();
    const stage = page.getByRole('group', { name: 'Board stage' });
    const todo = stage.getByRole('button', { name: /^To Do\b/ });
    await todo.tap();
    const blockedFirst = page.getByRole('button', { name: 'Blocked first' });
    await blockedFirst.press('Space');
    const list = page.getByRole('list', { name: 'Tasks', exact: true });
    const rows = list.getByRole('listitem');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('Dependent delivery');
    await expect(rows.first()).toContainText('Confirm supplier');

    const search = page.getByRole('textbox', { name: 'Search tasks' });
    await search.fill('no matching phone delivery tasks');
    await expect(page.getByText('No tasks in this view.', { exact: true })).toBeVisible();
    await expect(page.getByText('Searching tasks…')).toHaveCount(0);
    await expect(rows).toHaveCount(0);
    await page.getByRole('button', { name: 'Clear search', exact: true }).tap();
    await expect(search).toHaveValue('');
    await expect(blockedFirst).toHaveAttribute('aria-pressed', 'true');
    await expect(rows.first()).toContainText('Dependent delivery');

    await context.setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await expect(
      page.getByRole('combobox', { name: 'Change status for Dependent delivery' })
    ).toBeDisabled();
    const updated = await request.patch(`${process.env.API_BASE_URL}/api/tasks/${dependency}`, {
      data: { status: 'done' },
    });
    expect(updated.ok()).toBe(true);

    let interruptBoardRead = true;
    await page.route('**/api/tasks?view=board', (route) =>
      interruptBoardRead ? route.fulfill({ status: 503 }) : route.fallback()
    );
    await context.setOffline(false);
    await page.reload();
    const unavailable = page.getByRole('alert').filter({ hasText: 'Task sync unavailable' });
    await expect(unavailable).toBeVisible();
    await expect(rows).toHaveCount(0);
    interruptBoardRead = false;
    await unavailable.getByRole('button', { name: 'Retry', exact: true }).tap();
    await expect(unavailable).not.toBeVisible();
    await expect(listLayout).toHaveAttribute('aria-pressed', 'true');
    await expect(todo).toHaveAttribute('aria-pressed', 'true');
    await expect(blockedFirst).toHaveAttribute('aria-pressed', 'true');
    await expect(
      page.getByText('Sorted by Blocked first, ascending', { exact: true })
    ).toBeAttached();
    await expect(rows).toHaveCount(2);
    const dependent = rows.filter({ hasText: 'Dependent delivery' });
    await expect(dependent).toContainText('Confirm receiving team');
    await expect(dependent).not.toContainText('Confirm supplier');

    await page.getByRole('button', { name: 'Clear all filters', exact: true }).tap();
    await expect(page.getByRole('button', { name: 'Clear all filters', exact: true })).toHaveCount(
      0
    );
    await expect(blockedFirst).toHaveAttribute('aria-pressed', 'true');
    await expect(todo).toHaveAttribute('aria-pressed', 'true');
  });

  test('opens Home across projects and supports stage selection, editing and sidebar focus on narrow and landscape screens', async ({
    page,
    context,
    browserName,
  }, testInfo) => {
    test.setTimeout(45_000);
    const title = 'Phone landscape editing';
    const alternate = 'A delivery from the other project';
    const project = 'Phone Cedar';
    const taskId = await seed(page, { title, project, dueDate: '2020-01-02' });
    await seed(page, { title: alternate, project: 'Phone Oak', dueDate: '2020-01-02' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/?project=${encodeURIComponent(project)}`);
    const nav = page.getByRole('navigation', { name: 'Mobile navigation' });
    const home = nav.getByRole('button', { name: 'Mobile home' });
    const listLayout = page.getByRole('button', { name: 'List', exact: true });
    const list = page.getByRole('list', { name: 'Tasks', exact: true });
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: alternate, exact: true })).toHaveCount(0);
    await listLayout.tap();
    await expect(list).toContainText(title);
    await home.tap();
    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeFocused();
    await expect(home).toHaveAttribute('aria-current', 'page');
    const overdue = page.getByRole('region', { name: 'Overdue', exact: true });
    await expect(
      overdue.getByRole('button', { name: new RegExp(`^${project} ${title}`) })
    ).toBeVisible();
    await expect(
      overdue.getByRole('button', { name: new RegExp(`^Phone Oak ${alternate}`) })
    ).toBeVisible();
    await expectNoPageOverflow(page, 390);

    await nav.getByRole('button', { name: 'Mobile board' }).tap();
    await expect(listLayout).toHaveAttribute('aria-pressed', 'true');
    await expect(list).toContainText(title);
    await expect(list).not.toContainText(alternate);
    const stage = page.getByRole('group', { name: 'Board stage' });
    await stage.getByRole('button', { name: /^Blocked\b/ }).tap();
    await expect(page.getByText('No tasks in this view.', { exact: true })).toBeVisible();
    await stage.getByRole('button', { name: /^To Do\b/ }).press('Enter');
    const entry = page.locator(`[data-task-id="${taskId}"]`);
    const detail = page.getByTestId('task-detail-panel');
    const titleInput = detail.getByRole('textbox', { name: 'Task title' });
    const more = page.getByRole('button', { name: 'More views', exact: true });
    const sidebar = page.getByRole('navigation', { name: 'Workspace navigation' });
    for (const [width, height] of [
      [320, 760],
      [390, 844],
      [640, 360],
      [768, 360],
    ]) {
      await page.setViewportSize({ width, height });
      await expectNoPageOverflow(page, width);
      await entry.tap();
      await expect(detail).toBeVisible();
      if (width <= 640) {
        const bounds = (await detail.boundingBox())!;
        expect(bounds.x).toBeCloseTo(16, 0);
        expect(bounds.width).toBeCloseTo(width - 32, 0);
        await detail.getByRole('button', { name: 'Expand task workspace', exact: true }).tap();
        await expect.poll(async () => (await detail.boundingBox())!.width).toBeCloseTo(width, 0);
        await detail.getByRole('button', { name: 'Exit expanded task workspace' }).tap();
      }
      await titleInput.tap();
      await expect(titleInput).toBeFocused();
      if (width === 390 && browserName === 'chromium') {
        const session = await context.newCDPSession(page);
        await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.5 });
        await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBe(1.5);
        await expect(titleInput).toBeInViewport();
        await expectNoPageOverflow(page, width);
        await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
        await session.detach();
      }
      if (width === 640) {
        // Exercise the focused editor with a shorter visible area, as when a keyboard is open.
        await page.setViewportSize({ width, height: 240 });
        await expect(titleInput).toBeInViewport();
        await expectNoPageOverflow(page, width);
      }
      if (width === 390 || width === 640) {
        const saved = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === `/api/tasks/${taskId}` &&
            response.request().method() === 'PATCH' &&
            response.ok()
        );
        await titleInput.fill(`${title}${width === 390 ? ' portrait edit' : ' saved'}`);
        await saved;
      }
      if (width === 640) {
        const screenshot = testInfo.outputPath('landscape-editor-640x240.png');
        await page.screenshot({ path: screenshot });
        await testInfo.attach('landscape editor with reduced viewport height', {
          path: screenshot,
        });
        await page.setViewportSize({ width, height });
      }
      await expectNoPageOverflow(page, width);
      await detail.getByRole('button', { name: 'Close task workspace' }).tap();
      await expect(entry).toBeFocused();
      await more.tap();
      await expect(sidebar).toBeVisible();
      await expect(sidebar.getByRole('button', { name: 'Board', exact: true })).toHaveAttribute(
        'aria-current',
        'page'
      );
      await page.keyboard.press('Escape');
      await expect(sidebar).not.toBeVisible();
      await expect(more).toBeFocused();
    }
    await page.reload();
    await expect(entry).toContainText(`${title} saved`);
  });
});
