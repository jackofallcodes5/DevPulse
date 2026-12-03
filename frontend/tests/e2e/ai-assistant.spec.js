import { test, expect } from '@playwright/test';

test.describe('DevPulse AI Assistant E2E', () => {
  const timestamp = Date.now();
  const testUser = {
    name: 'AI E2E User',
    username: `ai_e2e_${timestamp}`,
    email: `ai_e2e_${timestamp}@devpulse.dev`,
    password: 'Password123!',
  };

  test('User can register, navigate to AI Assistant, and manage conversations', async ({ page }) => {
    await page.goto('/register');
    await page.fill('input[placeholder="Gaurang"]', testUser.name);
    await page.fill('input[placeholder="gaurang"]', testUser.username);
    await page.fill('input[type="email"]', testUser.email);
    await page.fill('input[type="password"]', testUser.password);
    await page.click('button[type="submit"]');

    await page.waitForURL('/dashboard');

    await page.click('a:has-text("AI Assistant")');
    await page.waitForURL('/ai');
    await expect(page.locator('h1')).toContainText('DevPulse AI Engineering Assistant');

    await page.click('button:has-text("New Conversation")');
    await expect(page.locator('text=New AI Conversation')).toBeVisible();
  });
});
