import { expect, test } from '@playwright/test';

const section = '/sprint-4/seccion-c';
const frames = {
  computador: ['570-686', '570-793', '570-920', '570-1073', '570-1252', '570-1520', '570-1751', '570-1977', '570-2162', '570-2321'],
  celular: ['570-749', '570-864', '570-1004', '570-1170', '570-1421', '570-1643', '570-1887', '570-2077', '570-2249', '570-2423'],
};

test('Sección C reproduce los diez frames con sus recursos y dimensiones de Figma', async ({ page }, info) => {
  const device = info.project.name.endsWith('mobile') ? 'celular' : 'computador';
  const [width, height] = device === 'celular' ? [390, 844] : [1440, 900];
  await page.setViewportSize({ width, height });
  for (const [index, frameId] of frames[device].entries()) {
    const state = String(index + 1).padStart(2, '0');
    await page.goto(`${section}/${state}?vista=${device}`);
    const artboard = page.locator(`[data-figma-frame="${frameId}"]`);
    await expect(artboard.getByRole('heading', { name: 'Cálculo II · Grupo A' })).toBeVisible();
    await artboard.evaluate(async element => {
      await document.fonts.ready;
      await Promise.all([...element.querySelectorAll('img')].map(image => image.decode()));
    });
    const box = await artboard.boundingBox();
    expect(box).toMatchObject({ x: 0, y: 0, width, height });

    const output = process.env.SECTION_C_SCREENSHOTS;
    if (output) {
      await artboard.screenshot({ path: `${output}/${device}-${state}.png`, scale: 'css', animations: 'disabled' });
    }
  }
});

test('Sección C navega entre estados, abre el panel, escribe un mensaje y anuncia cambios', async ({ page }) => {
  await page.goto(section);
  await page.getByRole('link', { name: 'Eventos y estados de sala' }).click();
  await expect(page).toHaveURL(/\/03\?/);
  await expect(page.getByRole('heading', { name: 'Cálculo II · Grupo A' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('status')).toHaveText('Mateo Gómez se unió a la sala · 4 participantes');

  const panel = page.getByRole('button', { name: 'Panel de participantes y chat' }).first();
  await panel.click();
  await expect(page).toHaveURL(/\/05\?/);
  await expect(panel).toHaveAttribute('aria-expanded', 'true');
  const message = page.getByRole('textbox', { name: 'Mensaje para la sala' });
  await message.fill('Revisemos el ejercicio.');
  await page.getByRole('button', { name: 'Enviar mensaje' }).click();
  await expect(page.getByRole('log', { name: 'Mensajes de la sala' })).toContainText('Revisemos el ejercicio.');
  await panel.click();
  await expect(page).toHaveURL(/\/08\?/);

  await page.goto(`${section}/05?recorrido=presence`);
  await expect(page.getByRole('heading', { name: 'Cálculo II · Grupo A' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('status')).toHaveText('Laura Díaz salió de la sala · 3 participantes');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Sección C · Entorno de sala' })).toBeVisible();
});

test('Sección C permite consultar los participantes adicionales', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.goto(`${section}/07?vista=${mobile ? 'celular' : 'computador'}`);
  await page.getByRole('button', { name: 'Ver más participantes' }).click();
  if (mobile) {
    await expect(page.getByRole('region', { name: 'Participantes adicionales' })).toContainText('Participante 9');
    await page.getByRole('button', { name: 'Cerrar' }).click();
    await expect(page.getByRole('region', { name: 'Participantes adicionales' })).toHaveCount(0);
  } else {
    await expect(page.getByRole('article', { name: 'Participante 9' })).toBeVisible();
    await expect(page.getByText('2 / 2', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Página anterior' }).click();
    await expect(page.getByText('1 / 2 · +3', { exact: true })).toBeVisible();
  }
});
