import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {
  initializeTestEnvironment,
  RulesTestEnvironment,
  assertFails,
  assertSucceeds
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, runTransaction } from 'firebase/firestore';

const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST;

test.describe('Reglas de Seguridad de Firestore (firestore.rules)', () => {
  test.describe.configure({ mode: 'serial' });
  let testEnv: RulesTestEnvironment | null = null;

  test.beforeAll(async () => {
    if (!EMULATOR_HOST) return;

    // Cargar reglas reales desde el archivo firestore.rules del proyecto
    const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
    const rules = fs.readFileSync(rulesPath, 'utf8');

    const hostParts = EMULATOR_HOST.split(':');
    const host = hostParts[0] || '127.0.0.1';
    const port = hostParts[1] ? parseInt(hostParts[1], 10) : 8080;

    testEnv = await initializeTestEnvironment({
      projectId: 'packing2026-rules-test',
      firestore: {
        rules,
        host,
        port
      }
    });
  });

  test.afterAll(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  test.beforeEach(async () => {
    // Si no está corriendo el emulador de Firestore, omitir automáticamente para mantener la suite en verde
    test.skip(
      !EMULATOR_HOST,
      'Omitido: Requiere el emulador de Firestore (variable FIRESTORE_EMULATOR_HOST no configurada). Ejecuta "npm run test:rules" para ejecutar con emulador.'
    );

    if (testEnv) {
      await testEnv.clearFirestore();
    }
  });

  // 1. Un usuario común no puede leer users/{otroUid}
  test('un usuario común no puede leer users/{otroUid}', async () => {
    if (!testEnv) return;

    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', 'alice'), {
        name: 'Alice User',
        email: 'alice@empresa.com',
        role: 'almacen',
        status: 'active',
        permissions: {},
        createdAt: new Date().toISOString()
      });
      await setDoc(doc(db, 'users', 'bob'), {
        name: 'Bob User',
        email: 'bob@empresa.com',
        role: 'vendedor',
        status: 'active',
        permissions: {},
        createdAt: new Date().toISOString()
      });
    });

    const aliceContext = testEnv.authenticatedContext('alice');
    const aliceDb = aliceContext.firestore();

    // Alice intenta leer el documento de Bob
    await assertFails(getDoc(doc(aliceDb, 'users', 'bob')));
  });

  // 2. Un usuario común sí puede leer su propio perfil users/{uid}
  test('un usuario común sí puede leer su propio perfil users/{uid}', async () => {
    if (!testEnv) return;

    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', 'alice'), {
        name: 'Alice User',
        email: 'alice@empresa.com',
        role: 'almacen',
        status: 'active',
        permissions: {},
        createdAt: new Date().toISOString()
      });
    });

    const aliceContext = testEnv.authenticatedContext('alice');
    const aliceDb = aliceContext.firestore();

    // Alice lee su propio documento
    await assertSucceeds(getDoc(doc(aliceDb, 'users', 'alice')));
  });

  // 3. Un usuario común no puede cambiar su propio role, status ni permissions
  test('un usuario común no puede cambiar su propio role, status ni permissions', async () => {
    if (!testEnv) return;

    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', 'alice'), {
        name: 'Alice User',
        email: 'alice@empresa.com',
        role: 'almacen',
        status: 'active',
        permissions: { inventoryView: true },
        createdAt: new Date().toISOString()
      });
    });

    const aliceContext = testEnv.authenticatedContext('alice');
    const aliceDb = aliceContext.firestore();

    // Intento 1: Escalación de privilegios cambiando role a admin
    await assertFails(updateDoc(doc(aliceDb, 'users', 'alice'), {
      role: 'admin'
    }));

    // Intento 2: Reactivación o alteración de status
    await assertFails(updateDoc(doc(aliceDb, 'users', 'alice'), {
      status: 'inactive'
    }));

    // Intento 3: Modificación no autorizada de permissions
    await assertFails(updateDoc(doc(aliceDb, 'users', 'alice'), {
      permissions: { manageUsers: true, admin: true }
    }));
  });

  // 4. Los documentos con passwordHash o salt son rechazados en create y en update
  test('los documentos con passwordHash o salt son rechazados en create y en update', async () => {
    if (!testEnv) return;

    const adminContext = testEnv.authenticatedContext('superadmin', { admin: true });
    const adminDb = adminContext.firestore();

    // Create rechazado por passwordHash
    await assertFails(setDoc(doc(adminDb, 'users', 'user_with_hash'), {
      name: 'User Leak',
      email: 'leak@empresa.com',
      role: 'almacen',
      status: 'active',
      permissions: {},
      passwordHash: 'insecure_sha256_hash_123',
      createdAt: new Date().toISOString()
    }));

    // Create rechazado por salt
    await assertFails(setDoc(doc(adminDb, 'users', 'user_with_salt'), {
      name: 'User Leak Salt',
      email: 'salt@empresa.com',
      role: 'almacen',
      status: 'active',
      permissions: {},
      salt: 'insecure_salt_456',
      createdAt: new Date().toISOString()
    }));

    // Configurar usuario válido sin hash ni salt
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', 'valid_user'), {
        name: 'Valid User',
        email: 'valid@empresa.com',
        role: 'almacen',
        status: 'active',
        permissions: {},
        createdAt: new Date().toISOString()
      });
    });

    const userContext = testEnv.authenticatedContext('valid_user');
    const userDb = userContext.firestore();

    // Update rechazado por passwordHash
    await assertFails(updateDoc(doc(userDb, 'users', 'valid_user'), {
      passwordHash: 'hash_added_later'
    }));

    // Update rechazado por salt
    await assertFails(updateDoc(doc(userDb, 'users', 'valid_user'), {
      salt: 'salt_added_later'
    }));
  });

  // 5. Solo un admin puede crear usuarios
  test('solo un admin puede crear usuarios', async () => {
    if (!testEnv) return;

    const aliceContext = testEnv.authenticatedContext('alice');
    const aliceDb = aliceContext.firestore();

    // Usuario común no puede crear otro usuario
    await assertFails(setDoc(doc(aliceDb, 'users', 'new_user'), {
      name: 'New User',
      email: 'new@empresa.com',
      role: 'almacen',
      status: 'active',
      permissions: {},
      createdAt: new Date().toISOString()
    }));

    // Administrador autenticado sí puede crear usuario
    const adminContext = testEnv.authenticatedContext('admin_user', { admin: true });
    const adminDb = adminContext.firestore();

    await assertSucceeds(setDoc(doc(adminDb, 'users', 'new_user_by_admin'), {
      name: 'New User By Admin',
      email: 'admin_created@empresa.com',
      role: 'almacen',
      status: 'active',
      permissions: {},
      createdAt: new Date().toISOString()
    }));
  });

  // 6. Un contador debe avanzar de forma estrictamente creciente para operadores y >= para admin
  test('un contador debe avanzar de forma creciente y no puede retroceder ni repetirse para operadores', async () => {
    if (!testEnv) return;

    // Configurar usuario no-admin con permiso packingListCreate y contador inicial en 10
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', 'operator'), {
        name: 'Operador Packing',
        email: 'operador@empresa.com',
        role: 'almacen',
        status: 'active',
        permissions: { packingListCreate: true },
        createdAt: new Date().toISOString()
      });
      await setDoc(doc(db, 'counters', 'packingListNo'), {
        currentValue: 10,
        updatedAt: new Date().toISOString()
      });
    });

    const opContext = testEnv.authenticatedContext('operator');
    const opDb = opContext.firestore();

    // Incremento normal +1 (10 -> 11) permitido para el operador
    await assertSucceeds(updateDoc(doc(opDb, 'counters', 'packingListNo'), {
      currentValue: 11,
      updatedAt: new Date().toISOString()
    }));

    // Salto creciente (11 -> 15) permitido cuando el correlativo se resincroniza hacia adelante
    await assertSucceeds(updateDoc(doc(opDb, 'counters', 'packingListNo'), {
      currentValue: 15,
      updatedAt: new Date().toISOString()
    }));

    // Repetir el mismo valor (15 -> 15) o retroceder (15 -> 9) RECHAZADO para el operador
    await assertFails(updateDoc(doc(opDb, 'counters', 'packingListNo'), {
      currentValue: 15,
      updatedAt: new Date().toISOString()
    }));
    await assertFails(updateDoc(doc(opDb, 'counters', 'packingListNo'), {
      currentValue: 9,
      updatedAt: new Date().toISOString()
    }));

    // Administrador sí puede actualizar >= (15 -> 50) para corrección o reconciliación
    const adminContext = testEnv.authenticatedContext('admin_user', { admin: true });
    const adminDb = adminContext.firestore();

    await assertSucceeds(updateDoc(doc(adminDb, 'counters', 'packingListNo'), {
      currentValue: 50,
      updatedAt: new Date().toISOString()
    }));
  });

  // 7. Un usuario sin permiso packingListCreate ni salesOrdersCreate no puede escribir contadores
  test('un usuario sin permiso packingListCreate ni salesOrdersCreate no puede escribir contadores', async () => {
    if (!testEnv) return;

    // Usuario activo sin permisos de creación
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', 'viewer'), {
        name: 'Lector Solo',
        email: 'viewer@empresa.com',
        role: 'almacen',
        status: 'active',
        permissions: { inventoryView: true },
        createdAt: new Date().toISOString()
      });
      await setDoc(doc(db, 'counters', 'packingListNo'), {
        currentValue: 10,
        updatedAt: new Date().toISOString()
      });
    });

    const viewerContext = testEnv.authenticatedContext('viewer');
    const viewerDb = viewerContext.firestore();

    // Intento de actualización de contador rechazado
    await assertFails(updateDoc(doc(viewerDb, 'counters', 'packingListNo'), {
      currentValue: 11,
      updatedAt: new Date().toISOString()
    }));

    // Intento de creación de nuevo contador rechazado
    await assertFails(setDoc(doc(viewerDb, 'counters', 'unauthorizedCounter'), {
      currentValue: 1,
      updatedAt: new Date().toISOString()
    }));
  });

  // 8. Un usuario fuera del horario laboral no puede leer inventario (si ya está implementado withinWorkingHours)
  test('un usuario fuera del horario laboral no puede leer inventario (si ya está implementado withinWorkingHours)', async () => {
    if (!testEnv) return;

    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', 'regular_user'), {
        name: 'Usuario Turno',
        email: 'turno@empresa.com',
        role: 'almacen',
        status: 'active',
        permissions: { inventoryView: true },
        createdAt: new Date().toISOString()
      });
      await setDoc(doc(db, 'inventory', 'roll_100'), {
        rollNumber: 'R-100',
        articleId: 'art-1',
        providerId: 'prov-1',
        initialMeters: 50,
        currentMeters: 50,
        status: 'available',
        createdAt: new Date().toISOString()
      });
    });

    const userContext = testEnv.authenticatedContext('regular_user');
    const userDb = userContext.firestore();

    // Evaluamos según la hora actual en America/Lima (UTC-5)
    const limaDate = new Date(Date.now() - 5 * 60 * 60 * 1000);
    const limaHour = limaDate.getUTCHours();

    if (limaHour < 6 || limaHour >= 20) {
      // Fuera de horario laboral (20:00 - 05:59): debe denegar acceso a lectura de inventario
      await assertFails(getDoc(doc(userDb, 'inventory', 'roll_100')));
    } else {
      // Dentro de horario laboral (06:00 - 19:59): debe permitir acceso a lectura
      await assertSucceeds(getDoc(doc(userDb, 'inventory', 'roll_100')));
    }
  });

  // Helper para crear un entorno de reglas con hora fija parametrizada (misma lógica de firestore.rules)
  async function createTimeMockedTestEnv(utcMillis: number, suffix: string): Promise<RulesTestEnvironment> {
    const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
    const rawRules = fs.readFileSync(rulesPath, 'utf8');
    const mockedRules = rawRules.replace(
      'function currentTime() {\n      return request.time;\n    }',
      `function currentTime() {\n      return timestamp.value(${utcMillis});\n    }`
    );
    const hostParts = (EMULATOR_HOST || '127.0.0.1:8080').split(':');
    const host = hostParts[0] || '127.0.0.1';
    const port = hostParts[1] ? parseInt(hostParts[1], 10) : 8080;

    return initializeTestEnvironment({
      projectId: `packing2026-rules-time-${suffix}`,
      firestore: { rules: mockedRules, host, port }
    });
  }

  // 9. Usuario sin permiso de inventario NO puede escribir en inventory
  test('usuario sin permiso de inventario NO puede escribir en inventory', async () => {
    if (!testEnv) return;

    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', 'seller_only'), {
        name: 'Vendedor',
        email: 'vendedor@empresa.com',
        role: 'vendedor',
        status: 'active',
        permissions: { inventoryView: true, salesOrdersCreate: true },
        createdAt: new Date().toISOString()
      });
      await setDoc(doc(db, 'inventory', 'roll_existing'), {
        rollNumber: 'R-001',
        articleId: 'art-1',
        providerId: 'prov-1',
        initialMeters: 100,
        currentMeters: 100,
        status: 'available',
        createdAt: new Date().toISOString()
      });
    });

    const sellerDb = testEnv.authenticatedContext('seller_only').firestore();

    await assertFails(setDoc(doc(sellerDb, 'inventory', 'roll_new'), {
      rollNumber: 'R-002',
      articleId: 'art-1',
      providerId: 'prov-1',
      initialMeters: 50,
      currentMeters: 50,
      status: 'available',
      createdAt: new Date().toISOString()
    }));

    await assertFails(updateDoc(doc(sellerDb, 'inventory', 'roll_existing'), {
      currentMeters: 20,
      status: 'partially_sold',
      updatedAt: new Date().toISOString()
    }));

    await assertFails(deleteDoc(doc(sellerDb, 'inventory', 'roll_existing')));
  });

  // 10. Usuario con inventoryAdd SÍ puede crear, pero NO borrar sin inventoryDelete
  test('usuario con inventoryAdd SÍ puede crear en inventory, pero NO borrar sin inventoryDelete', async () => {
    if (!testEnv) return;

    // 14:00 Lima (19:00 UTC) si el reloj local está fuera de horario, o usar testEnv directo dentro de horario
    const limaNow = new Date(Date.now() - 5 * 60 * 60 * 1000).getUTCHours();
    const envToUse = (limaNow >= 6 && limaNow < 20)
      ? testEnv
      : await createTimeMockedTestEnv(Date.UTC(2026, 11, 17, 19, 0, 0), 'inv-add');

    try {
      if (envToUse !== testEnv) {
        await envToUse.clearFirestore();
      }

      await envToUse.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore();
        await setDoc(doc(db, 'users', 'adder_user'), {
          name: 'Ingreso Almacen',
          email: 'ingreso@empresa.com',
          role: 'custom',
          status: 'active',
          permissions: { inventoryView: true, inventoryAdd: true, inventoryDelete: false },
          createdAt: new Date().toISOString()
        });
        await setDoc(doc(db, 'users', 'deleter_user'), {
          name: 'Baja Almacen',
          email: 'baja@empresa.com',
          role: 'custom',
          status: 'active',
          permissions: { inventoryView: true, inventoryDelete: true },
          createdAt: new Date().toISOString()
        });
      });

      const adderDb = envToUse.authenticatedContext('adder_user').firestore();
      const deleterDb = envToUse.authenticatedContext('deleter_user').firestore();

      // Puede crear rollo con inventoryAdd
      await assertSucceeds(setDoc(doc(adderDb, 'inventory', 'roll_added_1'), {
        rollNumber: 'R-ADD-1',
        articleId: 'art-1',
        providerId: 'prov-1',
        initialMeters: 80,
        currentMeters: 80,
        status: 'available',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }));

      // NO puede borrar sin inventoryDelete
      await assertFails(deleteDoc(doc(adderDb, 'inventory', 'roll_added_1')));

      // Con inventoryDelete SÍ puede borrar
      await assertSucceeds(deleteDoc(doc(deleterDb, 'inventory', 'roll_added_1')));
    } finally {
      if (envToUse !== testEnv) {
        await envToUse.cleanup();
      }
    }
  });

  // 11. Usuario con status: 'disabled' NO puede leer ni escribir nada
  test('usuario con status disabled NO puede leer ni escribir nada', async () => {
    if (!testEnv) return;

    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', 'disabled_user'), {
        name: 'Usuario Deshabilitado',
        email: 'disabled@empresa.com',
        role: 'admin',
        status: 'disabled',
        permissions: {
          inventoryView: true,
          inventoryAdd: true,
          inventoryDelete: true,
          packingListCreate: true,
          manageClients: true,
          manageUsers: true
        },
        createdAt: new Date().toISOString()
      });
      await setDoc(doc(db, 'inventory', 'roll_locked'), {
        rollNumber: 'R-LOCK',
        articleId: 'art-1',
        providerId: 'prov-1',
        initialMeters: 50,
        currentMeters: 50,
        status: 'available',
        createdAt: new Date().toISOString()
      });
      await setDoc(doc(db, 'clients', 'cli_1'), {
        name: 'Cliente Test',
        dni: '12345678',
        createdAt: new Date().toISOString()
      });
      await setDoc(doc(db, 'counters', 'packingListNo'), {
        currentValue: 5,
        updatedAt: new Date().toISOString()
      });
    });

    const disabledDb = testEnv.authenticatedContext('disabled_user').firestore();

    await assertFails(getDoc(doc(disabledDb, 'users', 'disabled_user')));
    await assertFails(updateDoc(doc(disabledDb, 'users', 'disabled_user'), { lastLoginAt: new Date().toISOString() }));
    await assertFails(getDoc(doc(disabledDb, 'inventory', 'roll_locked')));
    await assertFails(setDoc(doc(disabledDb, 'inventory', 'roll_new_disabled'), {
      rollNumber: 'R-X',
      articleId: 'art-1',
      providerId: 'prov-1',
      initialMeters: 10,
      currentMeters: 10,
      status: 'available',
      createdAt: new Date().toISOString()
    }));
    await assertFails(getDoc(doc(disabledDb, 'clients', 'cli_1')));
    await assertFails(setDoc(doc(disabledDb, 'clients', 'cli_2'), {
      name: 'Blocked Client',
      dni: '87654321',
      createdAt: new Date().toISOString()
    }));
    await assertFails(getDoc(doc(disabledDb, 'counters', 'packingListNo')));
    await assertFails(updateDoc(doc(disabledDb, 'counters', 'packingListNo'), { currentValue: 6 }));
  });

  // 12. Usuario estándar fuera de horario NO puede acceder y el administrador (admin/superadmin) SÍ (hora simulada)
  test('usuario estándar fuera de horario NO puede acceder y administrador SÍ (simulación determinista de hora)', async () => {
    // 20:00 Lima = 01:00 UTC del día siguiente (2026-12-18T01:00:00Z)
    const offHoursEnv = await createTimeMockedTestEnv(Date.UTC(2026, 11, 18, 1, 0, 0), 'offhours-2000');
    // 06:00 Lima = 11:00 UTC (2026-12-17T11:00:00Z)
    const inHoursEnv = await createTimeMockedTestEnv(Date.UTC(2026, 11, 17, 11, 0, 0), 'inhours-0600');

    try {
      for (const env of [offHoursEnv, inHoursEnv]) {
        await env.clearFirestore();
        await env.withSecurityRulesDisabled(async (context) => {
          const db = context.firestore();
          await setDoc(doc(db, 'users', 'std_op'), {
            name: 'Operador Estandar',
            email: 'std@empresa.com',
            role: 'almacen',
            status: 'active',
            permissions: { inventoryView: true, inventoryAdd: true, manageClients: true },
            createdAt: new Date().toISOString()
          });
          await setDoc(doc(db, 'users', 'role_admin'), {
            name: 'Admin Rol',
            email: 'adminrol@empresa.com',
            role: 'admin',
            status: 'active',
            permissions: {},
            createdAt: new Date().toISOString()
          });
          await setDoc(doc(db, 'users', 'role_superadmin'), {
            name: 'Superadmin Rol',
            email: 'superrol@empresa.com',
            role: 'superadmin',
            status: 'active',
            permissions: {},
            createdAt: new Date().toISOString()
          });
          await setDoc(doc(db, 'inventory', 'roll_shift'), {
            rollNumber: 'R-SHIFT',
            articleId: 'art-1',
            providerId: 'prov-1',
            initialMeters: 60,
            currentMeters: 60,
            status: 'available',
            createdAt: new Date().toISOString()
          });
        });
      }

      // Fuera de horario (20:00 Lima): usuario estándar rechazado, admin y superadmin permitidos
      const offStdDb = offHoursEnv.authenticatedContext('std_op').firestore();
      const offAdminDb = offHoursEnv.authenticatedContext('role_admin').firestore();
      const offSuperAdminDb = offHoursEnv.authenticatedContext('role_superadmin').firestore();

      await assertFails(getDoc(doc(offStdDb, 'inventory', 'roll_shift')));
      await assertFails(getDoc(doc(offStdDb, 'users', 'std_op')));
      await assertFails(setDoc(doc(offStdDb, 'clients', 'cli_off'), { name: 'Off', dni: '11111111', createdAt: new Date().toISOString() }));

      await assertSucceeds(getDoc(doc(offAdminDb, 'inventory', 'roll_shift')));
      await assertSucceeds(setDoc(doc(offAdminDb, 'clients', 'cli_admin_off'), { name: 'Admin Off', dni: '22222222', createdAt: new Date().toISOString() }));
      await assertSucceeds(getDoc(doc(offSuperAdminDb, 'inventory', 'roll_shift')));

      // Dentro de horario (06:00 Lima): usuario estándar permitido
      const inStdDb = inHoursEnv.authenticatedContext('std_op').firestore();
      await assertSucceeds(getDoc(doc(inStdDb, 'inventory', 'roll_shift')));
      await assertSucceeds(setDoc(doc(inStdDb, 'clients', 'cli_in'), { name: 'In Hours', dni: '33333333', createdAt: new Date().toISOString() }));
    } finally {
      await offHoursEnv.cleanup();
      await inHoursEnv.cleanup();
    }
  });

  // 13. Usuario con packingListCreate SÍ puede completar transacción atómica (packing list + descuento inventario + contador)
  test('usuario con packingListCreate SÍ puede completar transacción de crear packing list + descontar inventario + incrementar contador', async () => {
    if (!testEnv) return;

    const limaNow = new Date(Date.now() - 5 * 60 * 60 * 1000).getUTCHours();
    const envToUse = (limaNow >= 6 && limaNow < 20)
      ? testEnv
      : await createTimeMockedTestEnv(Date.UTC(2026, 11, 17, 19, 0, 0), 'pl-tx');

    try {
      if (envToUse !== testEnv) {
        await envToUse.clearFirestore();
      }

      await envToUse.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore();
        await setDoc(doc(db, 'users', 'pl_operator'), {
          name: 'Despachador PL',
          email: 'pl@empresa.com',
          role: 'custom',
          status: 'active',
          permissions: { packingListCreate: true },
          createdAt: new Date().toISOString()
        });
        await setDoc(doc(db, 'counters', 'packingListNo'), {
          currentValue: 10,
          updatedAt: new Date().toISOString()
        });
        await setDoc(doc(db, 'inventory', 'roll_tx_1'), {
          rollNumber: 'R-TX-1',
          articleId: 'art-1',
          providerId: 'prov-1',
          initialMeters: 100,
          currentMeters: 100,
          status: 'available',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        });
      });

      const opDb = envToUse.authenticatedContext('pl_operator').firestore();

      await assertSucceeds(runTransaction(opDb, async (transaction) => {
        const counterRef = doc(opDb, 'counters', 'packingListNo');
        const rollRef = doc(opDb, 'inventory', 'roll_tx_1');
        const plRef = doc(opDb, 'packinglists', 'pl_tx_11');

        const counterSnap = await transaction.get(counterRef);
        const rollSnap = await transaction.get(rollRef);

        const nextVal = Number(counterSnap.data()?.currentValue || 0) + 1;
        const nextMeters = Number(rollSnap.data()?.currentMeters || 0) - 35;

        transaction.set(counterRef, {
          currentValue: nextVal,
          updatedAt: new Date().toISOString()
        }, { merge: true });

        transaction.set(plRef, {
          id: 'pl_tx_11',
          packingListNo: `PL-${String(nextVal).padStart(4, '0')}`,
          type: 'corte',
          clientId: 'cli-1',
          sellerId: 'sel-1',
          date: '2026-12-17',
          items: [{ id: 'item-1', rollId: 'roll_tx_1', rollNumber: 'R-TX-1', articleId: 'art-1', providerId: 'prov-1', meters: 35, lot: '', partida: '', tono: '' }],
          totalMeters: 35,
          totalRollsOrCuts: 1,
          importantNotice: 'Revisar el rollo antes de cortar y conservar la etiqueta.',
          createdAt: new Date().toISOString(),
          appVersion: '2.6r'
        });

        transaction.update(rollRef, {
          currentMeters: nextMeters,
          status: 'partially_sold',
          updatedAt: new Date().toISOString()
        });
      }));

      // Verificar que no puede alterar initialMeters ni borrar rollos ni anular packing list sin permiso
      await assertFails(updateDoc(doc(opDb, 'inventory', 'roll_tx_1'), {
        initialMeters: 999,
        currentMeters: 65,
        status: 'partially_sold',
        updatedAt: new Date().toISOString()
      }));
      await assertFails(deleteDoc(doc(opDb, 'packinglists', 'pl_tx_11')));

      // Verificar estado persistido tras la transacción
      await envToUse.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore();
        const cSnap = await getDoc(doc(db, 'counters', 'packingListNo'));
        const rSnap = await getDoc(doc(db, 'inventory', 'roll_tx_1'));
        const pSnap = await getDoc(doc(db, 'packinglists', 'pl_tx_11'));
        expect(cSnap.data()?.currentValue).toBe(11);
        expect(rSnap.data()?.currentMeters).toBe(65);
        expect(rSnap.data()?.status).toBe('partially_sold');
        expect(pSnap.exists()).toBe(true);
      });
    } finally {
      if (envToUse !== testEnv) {
        await envToUse.cleanup();
      }
    }
  });

  // 14. Usuario sin sesión NO puede leer ni escribir nada
  test('usuario sin sesión NO puede leer ni escribir en ninguna colección', async () => {
    if (!testEnv) return;

    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'providers', 'p1'), { name: 'Prov', createdAt: new Date().toISOString() });
      await setDoc(doc(db, 'inventory', 'r1'), { rollNumber: '1', initialMeters: 10, currentMeters: 10, status: 'available' });
      await setDoc(doc(db, 'packinglists', 'pl1'), { packingListNo: 'PL-0001', totalMeters: 10 });
      await setDoc(doc(db, 'counters', 'packingListNo'), { currentValue: 1 });
      await setDoc(doc(db, 'users', 'u1'), { name: 'U1', role: 'almacen', status: 'active', permissions: {} });
    });

    const unauthDb = testEnv.unauthenticatedContext().firestore();

    await assertFails(getDoc(doc(unauthDb, 'providers', 'p1')));
    await assertFails(setDoc(doc(unauthDb, 'providers', 'p2'), { name: 'Hack' }));
    await assertFails(getDoc(doc(unauthDb, 'articles', 'a1')));
    await assertFails(setDoc(doc(unauthDb, 'clients', 'c1'), { name: 'Hack' }));
    await assertFails(setDoc(doc(unauthDb, 'sellers', 's1'), { name: 'Hack' }));
    await assertFails(getDoc(doc(unauthDb, 'inventory', 'r1')));
    await assertFails(setDoc(doc(unauthDb, 'inventory', 'r2'), { initialMeters: 10, currentMeters: 10 }));
    await assertFails(getDoc(doc(unauthDb, 'packinglists', 'pl1')));
    await assertFails(getDoc(doc(unauthDb, 'sales_orders', 'so1')));
    await assertFails(getDoc(doc(unauthDb, 'counters', 'packingListNo')));
    await assertFails(updateDoc(doc(unauthDb, 'counters', 'packingListNo'), { currentValue: 2 }));
    await assertFails(getDoc(doc(unauthDb, 'users', 'u1')));
    await assertFails(setDoc(doc(unauthDb, 'users', 'u2'), { name: 'Hack', role: 'admin', status: 'active' }));
  });

  // 15. Contador en 5 con packing list existente PL-0010: usuario con packingListCreate puede escribir 11
  test('contador en 5 con PL-0010 existente: usuario con packingListCreate puede escribir 11', async () => {
    if (!testEnv) return;

    const limaNow = new Date(Date.now() - 5 * 60 * 60 * 1000).getUTCHours();
    const envToUse = (limaNow >= 6 && limaNow < 20)
      ? testEnv
      : await createTimeMockedTestEnv(Date.UTC(2026, 11, 17, 19, 0, 0), 'counter-resync');

    try {
      if (envToUse !== testEnv) {
        await envToUse.clearFirestore();
      }

      await envToUse.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore();
        await setDoc(doc(db, 'users', 'pl_resync_op'), {
          name: 'Operador Resync',
          email: 'resync@empresa.com',
          role: 'almacen',
          status: 'active',
          permissions: { packingListCreate: true },
          createdAt: new Date().toISOString()
        });
        await setDoc(doc(db, 'counters', 'packingListNo'), {
          currentValue: 5,
          updatedAt: new Date().toISOString()
        });
        await setDoc(doc(db, 'packinglists', 'pl_existing_10'), {
          id: 'pl_existing_10',
          packingListNo: 'PL-0010',
          type: 'corte',
          clientId: 'cli-1',
          sellerId: 'sel-1',
          date: '2026-12-17',
          items: [],
          totalMeters: 20,
          totalRollsOrCuts: 1,
          createdAt: new Date().toISOString()
        });
      });

      const opDb = envToUse.authenticatedContext('pl_resync_op').firestore();

      // Simular cálculo de PackingListForm.tsx: Math.max(5, 10) + 1 = 11 dentro de transacción
      await assertSucceeds(runTransaction(opDb, async (transaction) => {
        const counterRef = doc(opDb, 'counters', 'packingListNo');
        const counterSnap = await transaction.get(counterRef);
        const currentVal = Number(counterSnap.data()?.currentValue || 0);
        const maxExistingNum = 10; // PL-0010
        const nextValue = Math.max(currentVal, maxExistingNum) + 1; // 11

        transaction.set(counterRef, {
          currentValue: nextValue,
          updatedAt: new Date().toISOString()
        }, { merge: true });

        transaction.set(doc(opDb, 'packinglists', 'pl_new_11'), {
          id: 'pl_new_11',
          packingListNo: 'PL-0011',
          type: 'corte',
          clientId: 'cli-1',
          sellerId: 'sel-1',
          date: '2026-12-17',
          items: [],
          totalMeters: 15,
          totalRollsOrCuts: 1,
          importantNotice: 'Revisar el rollo antes de cortar y conservar la etiqueta.',
          createdAt: new Date().toISOString(),
          appVersion: '2.6r'
        });
      }));

      await envToUse.withSecurityRulesDisabled(async (context) => {
        const snap = await getDoc(doc(context.firestore(), 'counters', 'packingListNo'));
        expect(snap.data()?.currentValue).toBe(11);
      });
    } finally {
      if (envToUse !== testEnv) {
        await envToUse.cleanup();
      }
    }
  });

  // 16. Contador en 5: usuario con packingListCreate NO puede retroceder escribiendo 3
  test('contador en 5: usuario con packingListCreate NO puede retroceder escribiendo 3', async () => {
    if (!testEnv) return;

    const limaNow = new Date(Date.now() - 5 * 60 * 60 * 1000).getUTCHours();
    const envToUse = (limaNow >= 6 && limaNow < 20)
      ? testEnv
      : await createTimeMockedTestEnv(Date.UTC(2026, 11, 17, 19, 0, 0), 'counter-rollback');

    try {
      if (envToUse !== testEnv) {
        await envToUse.clearFirestore();
      }

      await envToUse.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore();
        await setDoc(doc(db, 'users', 'pl_rollback_op'), {
          name: 'Operador Rollback',
          email: 'rollback@empresa.com',
          role: 'almacen',
          status: 'active',
          permissions: { packingListCreate: true },
          createdAt: new Date().toISOString()
        });
        await setDoc(doc(db, 'counters', 'packingListNo'), {
          currentValue: 5,
          updatedAt: new Date().toISOString()
        });
      });

      const opDb = envToUse.authenticatedContext('pl_rollback_op').firestore();

      await assertFails(updateDoc(doc(opDb, 'counters', 'packingListNo'), {
        currentValue: 3,
        updatedAt: new Date().toISOString()
      }));
    } finally {
      if (envToUse !== testEnv) {
        await envToUse.cleanup();
      }
    }
  });

  // 17. isOwnerEmail() exige email_verified == true; token sin verificar debe fallar
  test('correo de dueño sin email_verified == true NO tiene privilegios y debe fallar', async () => {
    if (!testEnv) return;

    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'inventory', 'roll_owner_test'), {
        rollNumber: 'R-OWNER',
        articleId: 'art-1',
        providerId: 'prov-1',
        initialMeters: 40,
        currentMeters: 40,
        status: 'available',
        createdAt: new Date().toISOString()
      });
    });

    // Token con email del dueño pero email_verified: false
    const unverifiedFalseDb = testEnv.authenticatedContext('owner_unverified_1', {
      email: 'paulcalebfs123@gmail.com',
      email_verified: false
    }).firestore();

    // Token con email del dueño pero sin claim email_verified
    const unverifiedMissingDb = testEnv.authenticatedContext('owner_unverified_2', {
      email: 'paulcalebfs123@gmail.com'
    }).firestore();

    await assertFails(getDoc(doc(unverifiedFalseDb, 'inventory', 'roll_owner_test')));
    await assertFails(setDoc(doc(unverifiedFalseDb, 'users', 'owner_unverified_1'), {
      name: 'Fake Owner',
      email: 'paulcalebfs123@gmail.com',
      role: 'admin',
      status: 'active',
      permissions: {},
      createdAt: new Date().toISOString()
    }));
    await assertFails(setDoc(doc(unverifiedFalseDb, 'clients', 'cli_hack'), {
      name: 'Hack',
      dni: '00000000',
      createdAt: new Date().toISOString()
    }));

    await assertFails(getDoc(doc(unverifiedMissingDb, 'inventory', 'roll_owner_test')));
    await assertFails(setDoc(doc(unverifiedMissingDb, 'users', 'owner_unverified_2'), {
      name: 'Fake Owner 2',
      email: 'paulcalebfs123@gmail.com',
      role: 'admin',
      status: 'active',
      permissions: {},
      createdAt: new Date().toISOString()
    }));

    // Token con email del dueño y email_verified: true sí tiene acceso
    const verifiedDb = testEnv.authenticatedContext('owner_verified', {
      email: 'paulcalebfs123@gmail.com',
      email_verified: true
    }).firestore();

    await assertSucceeds(getDoc(doc(verifiedDb, 'inventory', 'roll_owner_test')));
    await assertSucceeds(setDoc(doc(verifiedDb, 'users', 'owner_verified'), {
      name: 'Owner Verified',
      email: 'paulcalebfs123@gmail.com',
      role: 'admin',
      status: 'active',
      permissions: {},
      createdAt: new Date().toISOString()
    }));
  });
});
