import React, { useState, useEffect, useRef, Suspense, lazy } from 'react';
import { 
  db, 
  seedDatabaseIfEmpty, 
  getLocalMode,
  setLocalMode,
  getLocalStorageCollection,
  seedLocalStorage,
  syncLocalDataToCloud
} from './firebase';
import { collection, onSnapshot, query, orderBy, limit } from 'firebase/firestore';
import { Client, Seller, Provider, Article, RollItem, PackingList, SalesOrder } from './types';

// Icons
import { 
  FileText, 
  History, 
  Settings, 
  User, 
  Warehouse, 
  CloudLightning,
  RefreshCw,
  Sun,
  Moon,
  Search,
  Download,
  ClipboardList,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  X,
  Users,
  LogOut,
  Key,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  Mail,
  ChevronDown
} from 'lucide-react';

// Components
import PackingListForm from './components/PackingListForm';
import AlertBanner from './components/AlertBanner';
import { useToast } from './context/ToastContext';
import { useAuth } from './context/AuthContext';
import { useLicense, LICENSE_OWNER_EMAIL } from './context/LicenseContext';
import LoginScreen from './components/LoginScreen';
import ChangePasswordModal from './components/ChangePasswordModal';

// Lazy-loaded modules for code-splitting
const PackingListHistory = lazy(() => import('./components/PackingListHistory'));
const InventoryManager = lazy(() => import('./components/InventoryManager'));
const CatalogManager = lazy(() => import('./components/CatalogManager'));
const SalesOrderManager = lazy(() => import('./components/SalesOrderManager'));
const PrintPackingList = lazy(() => import('./components/PrintPackingList'));
const QuickSearchPalette = lazy(() => import('./components/QuickSearchPalette'));
const DevRulesMonitor = lazy(() => import('./components/DevRulesMonitor'));
const UserManager = lazy(() => import('./components/UserManager'));
const LicenseManager = lazy(() => import('./components/LicenseManager'));

type AppTab = 'generate' | 'sales_order' | 'catalogs' | 'inventory' | 'history' | 'users' | 'license';

export default function App() {
  const toast = useToast();
  const { currentUser, isLoading: authLoading, logout, hasPermission, mustChangePassword } = useAuth();
  const {
    licenseState,
    enforced: licenseEnforced,
    hasLicenseDoc,
    startDate: licenseStartDate,
    validUntil: licenseValidUntil,
    graceDays: licenseGraceDays,
    contactInfo: licenseContactInfo,
    daysRemaining: licenseDaysRemaining,
    graceDaysRemaining: licenseGraceDaysRemaining,
    isOwner: isLicenseOwner,
    isReadOnly: isLicenseReadOnly
  } = useLicense();
  const [dismissedInfoLicenseBanner, setDismissedInfoLicenseBanner] = useState(false);
  const [dismissedLicenseModalKey, setDismissedLicenseModalKey] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem('wms_license_modal_dismissed');
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (!authLoading && !currentUser) {
      setDismissedLicenseModalKey(null);
      try {
        sessionStorage.removeItem('wms_license_modal_dismissed');
      } catch {}
    }
  }, [authLoading, currentUser]);
  const resolvedLicenseContact = (licenseContactInfo || '').trim() || LICENSE_OWNER_EMAIL;
  const userEmail = (currentUser?.email || '').trim().toLowerCase();
  const isSuperAdmin = userEmail === 'paulcalebfs123@gmail.com';
  const userRole = (currentUser?.role || '').trim().toLowerCase();
  const isAdmin = 
    isSuperAdmin || 
    userRole === 'admin' || 
    userRole === 'superadmin' || 
    userRole === 'administrador' ||
    currentUser?.permissions?.manageUsers === true ||
    currentUser?.permissions?.systemConfig === true;
  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const [activeTab, setActiveTab] = useState<AppTab>('generate');
  const [currentOperator, setCurrentOperator] = useState('Paul Almacén');

  // Cerrar menú de usuario al hacer clic fuera del contenedor (Click-Outside)
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setIsUserMenuOpen(false);
      }
    };

    if (isUserMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isUserMenuOpen]);

  // Modo Prueba (Simulación sin guardar en base de datos ni consumir correlativos)
  const [isTestMode, setIsTestMode] = useState<boolean>(() => {
    return localStorage.getItem('texflow_test_mode') === 'true';
  });

  // Sync operator with authenticated user
  useEffect(() => {
    if (currentUser?.name) {
      setCurrentOperator(currentUser.name);
    }
  }, [currentUser?.name]);

  // 4. Restricción de horario laboral (6:00 AM a 8:00 PM) para usuarios no administradores
  // Los administradores y super administradores tienen acceso 24/7 sin restricción
  useEffect(() => {
    if (!currentUser || isAdmin) return;

    const checkWorkingHours = () => {
      // Hora de Lima (UTC-5, constante sin horario de verano)
      const limaDate = new Date(Date.now() - 5 * 60 * 60 * 1000);
      const currentHour = limaDate.getUTCHours();
      // Si la hora está fuera de 6:00 AM a 7:59:59 PM (hora < 6 o hora >= 20)
      if (currentHour < 6 || currentHour >= 20) {
        logout();
        toast.warning('Tu jornada laboral ha concluido. El horario para tu rol es de 6:00 AM a 8:00 PM. Los administradores tienen acceso 24/7.', {
          title: 'Jornada Laboral Concluida',
          duration: 10000
        });
      }
    };

    // Verificar de inmediato al tener sesión activa
    checkWorkingHours();

    // Monitorear cada 1 minuto (60,000 ms)
    const intervalId = setInterval(checkWorkingHours, 60000);
    return () => clearInterval(intervalId);
  }, [currentUser, isAdmin, logout, toast]);

  // 5. Cierre de sesión automático por inactividad (30 minutos continuos sin interacción)
  useEffect(() => {
    if (!currentUser) return;

    const INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutos
    let timer: ReturnType<typeof setTimeout>;

    const handleInactivityTimeout = () => {
      logout();
      toast.info('Tu sesión se ha cerrado por inactividad para proteger la seguridad del almacén.', {
        title: 'Sesión Cerrada por Inactividad',
        duration: 10000
      });
    };

    const resetTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(handleInactivityTimeout, INACTIVITY_TIMEOUT_MS);
    };

    // Eventos de interacción del usuario
    const events: (keyof WindowEventMap)[] = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'];
    events.forEach((evt) => {
      window.addEventListener(evt, resetTimer, { passive: true });
    });

    // Iniciar temporizador
    resetTimer();

    return () => {
      clearTimeout(timer);
      events.forEach((evt) => {
        window.removeEventListener(evt, resetTimer);
      });
    };
  }, [currentUser, logout, toast]);

  // Adjust active tab if user doesn't have permission for current tab
  useEffect(() => {
    if (!currentUser) return;
    const permittedTabs: AppTab[] = [];
    if (hasPermission('packingListCreate')) permittedTabs.push('generate');
    if (hasPermission('salesOrdersCreate') || hasPermission('salesOrdersView')) permittedTabs.push('sales_order');
    if (hasPermission('manageArticles') || hasPermission('manageProviders') || hasPermission('manageClients') || hasPermission('manageSellers')) permittedTabs.push('catalogs');
    if (hasPermission('inventoryView')) permittedTabs.push('inventory');
    if (hasPermission('packingListHistory')) permittedTabs.push('history');
    if (hasPermission('manageUsers') || currentUser.role === 'admin') permittedTabs.push('users');
    if (isLicenseOwner) permittedTabs.push('license');

    if (permittedTabs.length > 0 && !permittedTabs.includes(activeTab)) {
      setActiveTab(permittedTabs[0]);
    }
  }, [currentUser, activeTab, hasPermission, isLicenseOwner]);

  const toggleTestMode = () => {
    if (!hasPermission('testModeAccess')) {
      toast.error('No tienes permiso para modificar el Modo Prueba.', {
        title: 'Acceso Denegado'
      });
      return;
    }
    setIsTestMode(prev => {
      const next = !prev;
      localStorage.setItem('texflow_test_mode', String(next));
      if (next) {
        toast.warning('🧪 MODO PRUEBA ACTIVADO: No se guardará nada en la base de datos ni se alterará ningún correlativo ni inventario.', {
          title: 'Modo Prueba Activado'
        });
      } else {
        toast.success('Modo normal activado. Las operaciones se registrarán normalmente en la base de datos.', {
          title: 'Modo Normal Restablecido'
        });
      }
      return next;
    });
  };
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    return (localStorage.getItem('wms-theme') as 'light' | 'dark') || 'light';
  });

  // Collapsible Sidebar States
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    return localStorage.getItem('texflow_sidebar_collapsed') === 'true';
  });
  const [isSidebarHovered, setIsSidebarHovered] = useState<boolean>(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState<boolean>(false);

  const isSidebarExpanded = !isSidebarCollapsed || isSidebarHovered;

  const toggleSidebarCollapse = () => {
    setIsSidebarCollapsed(prev => {
      const next = !prev;
      localStorage.setItem('texflow_sidebar_collapsed', String(next));
      return next;
    });
    setIsSidebarHovered(false);
  };

  useEffect(() => {
    localStorage.setItem('wms-theme', theme);
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [theme]);

  // Database States
  const [clients, setClients] = useState<Client[]>([]);
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [articles, setArticles] = useState<Article[]>([]);
  const [inventory, setInventory] = useState<RollItem[]>([]);
  const [inventoryLimit, setInventoryLimit] = useState(200);
  const [inventoryHasMore, setInventoryHasMore] = useState(false);
  const [packingLists, setPackingLists] = useState<PackingList[]>([]);
  const [salesOrders, setSalesOrders] = useState<SalesOrder[]>([]);
  const [listenerRefreshKey, setListenerRefreshKey] = useState(0);

  // Print Modal State
  const [selectedPrintList, setSelectedPrintList] = useState<PackingList | null>(null);

  // Edit & Duplicate States
  const [editingPackingList, setEditingPackingList] = useState<PackingList | null>(null);
  const [isDuplicate, setIsDuplicate] = useState(false);

  // Quick Search States
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [catalogInitialTab, setCatalogInitialTab] = useState<'clients' | 'articles' | 'providers' | 'sellers' | undefined>(undefined);
  const [catalogSearchQuery, setCatalogSearchQuery] = useState('');
  const [historySearchQuery, setHistorySearchQuery] = useState('');
  const [inventorySearchQuery, setInventorySearchQuery] = useState('');

  // Handle manual sidebar tab changes (clears search query preset)
  const handleTabChange = (tab: AppTab) => {
    setCatalogInitialTab(undefined);
    setCatalogSearchQuery('');
    setHistorySearchQuery('');
    setInventorySearchQuery('');
    setActiveTab(tab);
    setIsMobileMenuOpen(false);
  };

  // Keyboard shortcut for Ctrl+K and Escape to close modals/views
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsSearchOpen(prev => !prev);
      } else if (e.key === 'Escape') {
        setIsSearchOpen(false);
        setSelectedPrintList(null);
        setShowConnectionErrorModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleSelectSearchResult = (type: 'client' | 'article' | 'packing_list' | 'inventory', item: any) => {
    if (type === 'client') {
      setCatalogInitialTab('clients');
      setCatalogSearchQuery(item.name);
      setActiveTab('catalogs');
    } else if (type === 'article') {
      setCatalogInitialTab('articles');
      setCatalogSearchQuery(item.name);
      setActiveTab('catalogs');
    } else if (type === 'packing_list') {
      setHistorySearchQuery(item.packingListNo);
      setActiveTab('history');
    } else if (type === 'inventory') {
      setInventorySearchQuery(item.rollNumber);
      setActiveTab('inventory');
    }
  };

  // loading state
  const [loading, setLoading] = useState(true);
  const [isLocal, setIsLocal] = useState(getLocalMode());
  const [showConnectionErrorModal, setShowConnectionErrorModal] = useState(false);
  const [connectionErrorReason, setConnectionErrorReason] = useState<string | null>(null);

  const [hasPendingSync, setHasPendingSync] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncResultModal, setSyncResultModal] = useState<{
    isOpen: boolean;
    success: boolean;
    message: string;
    counts?: {
      providers: number;
      articles: number;
      clients: number;
      sellers: number;
      inventory: number;
      packinglists: number;
      sales_orders?: number;
    };
  } | null>(null);

  useEffect(() => {
    const collections = ['providers', 'articles', 'clients', 'sellers', 'inventory', 'packinglists', 'sales_orders'];
    const hasPending = collections.some(col => {
      const items = getLocalStorageCollection(col);
      return items.some((item: any) => (item.id && String(item.id).startsWith('local-')) || item._dirty === true);
    });
    setHasPendingSync(hasPending);
  }, [isLocal, clients, sellers, providers, articles, inventory, packingLists, salesOrders]);

  const handleSyncLocalData = async () => {
    setIsSyncing(true);
    try {
      const result = await syncLocalDataToCloud();
      if (result.success) {
        setSyncResultModal({
          isOpen: true,
          success: true,
          message: '¡Los datos creados en modo local se han sincronizado exitosamente con la nube!',
          counts: result.uploadedCounts
        });
      } else {
        setSyncResultModal({
          isOpen: true,
          success: false,
          message: result.error || 'Ocurrió un error inesperado al intentar sincronizar los datos.'
        });
      }
    } catch (err: any) {
      setSyncResultModal({
        isOpen: true,
        success: false,
        message: `Fallo inesperado: ${err?.message || err}`
      });
    } finally {
      setIsSyncing(false);
    }
  };

  const loadLocalData = () => {
    seedLocalStorage();
    setClients(getLocalStorageCollection('clients'));
    setSellers(getLocalStorageCollection('sellers'));
    setProviders(getLocalStorageCollection('providers'));
    setArticles(getLocalStorageCollection('articles'));
    setInventory(getLocalStorageCollection('inventory'));
    setPackingLists(getLocalStorageCollection('packinglists'));
    setSalesOrders(getLocalStorageCollection('sales_orders'));
    setIsLocal(true);
    setLocalMode(true);
    setLoading(false);
  };

  const handleChooseLocalMode = () => {
    setShowConnectionErrorModal(false);
    loadLocalData();
  };

  const handleTryConnectCloud = () => {
    setLocalMode(false);
    setIsLocal(false);
    setLoading(true);
    window.location.reload();
  };

  // Trigger Database Seed + Firestore listeners (ONLY when authenticated)
  useEffect(() => {
    let unsubs: (() => void)[] = [];
    let timeoutId: any = null;
    let fallbackTriggered = false;

    // IMPORTANT: If user is not authenticated, do NOT attempt to query or seed Firestore
    if (!currentUser) {
      setLoading(false);
      return;
    }

    const triggerFallback = (reason: string) => {
      if (fallbackTriggered) return;
      fallbackTriggered = true;
      console.warn(`Connection issue detected: ${reason}`);
      
      // Clear timeout
      if (timeoutId) clearTimeout(timeoutId);
      
      // Unsubscribe from any active listeners
      unsubs.forEach(unsub => {
        try { unsub(); } catch(e) {}
      });
      unsubs = [];
      
      setConnectionErrorReason(reason);
      setLoading(false);

      // Show connection modal if user wasn't explicitly in local mode
      if (!getLocalMode()) {
        setShowConnectionErrorModal(true);
      } else {
        loadLocalData();
      }
    };

    async function initDb() {
      // Always pre-seed local storage so fallback is instant if needed
      seedLocalStorage();

      // Check user's preferred or current local mode
      if (getLocalMode()) {
        triggerFallback("User previously active in Local Mode");
        return;
      }

      // Aumentar el tiempo de espera de conexión a la nube a 30 segundos sin fallback automático agresivo
      timeoutId = setTimeout(() => {
        triggerFallback("Firestore connection timeout (30 seconds)");
      }, 30000);

      try {
        // Seed first to prevent empty dashboard
        await seedDatabaseIfEmpty();
        
        // Start Realtime Firestore Observers
        const unsubClients = onSnapshot(collection(db, 'clients'), (snapshot) => {
          const list: Client[] = [];
          snapshot.forEach(doc => list.push({ ...doc.data(), id: doc.id } as Client));
          setClients(list);
        }, (error: any) => {
          console.error("Firestore Clients error:", error);
          if (error?.code === 'permission-denied') {
            if (isAdmin) {
              console.warn("Ignoring permission-denied for admin on clients, loading local/empty cache");
              setClients(getLocalStorageCollection('clients'));
            } else {
              triggerFallback("Clients Permission Denied / Error");
            }
          }
        });
        unsubs.push(unsubClients);

        const unsubSellers = onSnapshot(collection(db, 'sellers'), (snapshot) => {
          const list: Seller[] = [];
          snapshot.forEach(doc => list.push({ ...doc.data(), id: doc.id } as Seller));
          setSellers(list);
        }, (error: any) => {
          console.error("Firestore Sellers error:", error);
          if (error?.code === 'permission-denied') {
            if (isAdmin) {
              setSellers(getLocalStorageCollection('sellers'));
            } else {
              triggerFallback("Sellers Permission Denied / Error");
            }
          }
        });
        unsubs.push(unsubSellers);

        const unsubProviders = onSnapshot(collection(db, 'providers'), (snapshot) => {
          const list: Provider[] = [];
          snapshot.forEach(doc => list.push({ ...doc.data(), id: doc.id } as Provider));
          setProviders(list);
        }, (error: any) => {
          console.error("Firestore Providers error:", error);
          if (error?.code === 'permission-denied') {
            if (isAdmin) {
              setProviders(getLocalStorageCollection('providers'));
            } else {
              triggerFallback("Providers Permission Denied / Error");
            }
          }
        });
        unsubs.push(unsubProviders);

        const unsubArticles = onSnapshot(collection(db, 'articles'), (snapshot) => {
          const list: Article[] = [];
          snapshot.forEach(doc => list.push({ ...doc.data(), id: doc.id } as Article));
          setArticles(list);
        }, (error: any) => {
          console.error("Firestore Articles error:", error);
          if (error?.code === 'permission-denied') {
            if (isAdmin) {
              setArticles(getLocalStorageCollection('articles'));
            } else {
              triggerFallback("Articles Permission Denied / Error");
            }
          }
        });
        unsubs.push(unsubArticles);

        const canReadPL =
          isAdmin ||
          hasPermission('packingListHistory') ||
          hasPermission('packingListCreate') ||
          hasPermission('packingListPrint') ||
          hasPermission('packingListExport') ||
          hasPermission('packingListCancel');

        if (canReadPL) {
          const unsubPackingLists = onSnapshot(collection(db, 'packinglists'), (snapshot) => {
            const list: PackingList[] = [];
            snapshot.forEach(doc => list.push({ ...doc.data(), id: doc.id } as PackingList));
            setPackingLists(list);
          }, (error: any) => {
            console.error("Firestore Packinglists error:", error);
            if (error?.code === 'permission-denied') {
              setPackingLists(getLocalStorageCollection('packinglists'));
            }
          });
          unsubs.push(unsubPackingLists);
        } else {
          setPackingLists([]);
        }

        const canReadSO =
          isAdmin ||
          hasPermission('salesOrdersView') ||
          hasPermission('salesOrdersCreate') ||
          hasPermission('salesOrdersPrint');

        if (canReadSO) {
          const unsubSalesOrders = onSnapshot(collection(db, 'sales_orders'), (snapshot) => {
            const list: SalesOrder[] = [];
            snapshot.forEach(doc => list.push({ ...doc.data(), id: doc.id } as SalesOrder));
            setSalesOrders(list);
          }, (error: any) => {
            console.error("Firestore SalesOrders error:", error);
            if (error?.code === 'permission-denied') {
              setSalesOrders(getLocalStorageCollection('sales_orders'));
            }
          });
          unsubs.push(unsubSalesOrders);
        } else {
          setSalesOrders([]);
        }

        // If we reach here successfully and didn't trigger fallback yet
        if (!fallbackTriggered) {
          clearTimeout(timeoutId);
          setIsLocal(false);
          setLocalMode(false);
          setLoading(false);
        }
      } catch (error) {
        console.error("Error initializing Firestore DB:", error);
        triggerFallback("Firestore Seed/Init failed");
      }
    }

    initDb();

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      unsubs.forEach(unsub => {
        try { unsub(); } catch(e) {}
      });
    };
  }, [currentUser?.id, currentUser?.role, JSON.stringify(currentUser?.permissions), listenerRefreshKey, isLocal]);

  // Separate independent effect for Inventory collection with limit
  useEffect(() => {
    if (!currentUser || getLocalMode?.() || isLocal) return;
    const canReadInv =
      isAdmin ||
      hasPermission('inventoryView') ||
      hasPermission('inventoryAdd') ||
      hasPermission('inventoryBulkImport') ||
      hasPermission('inventoryAdjust') ||
      hasPermission('inventoryDelete') ||
      hasPermission('packingListCreate') ||
      hasPermission('packingListCancel') ||
      hasPermission('manageArticles') ||
      hasPermission('manageProviders');
    if (!canReadInv) {
      setInventory([]);
      setInventoryHasMore(false);
      return;
    }
    const unsubInventory = onSnapshot(
      query(collection(db, 'inventory'), orderBy('createdAt', 'desc'), limit(inventoryLimit)),
      (snapshot) => {
        const list: RollItem[] = [];
        snapshot.forEach(doc => list.push({ ...doc.data(), id: doc.id } as RollItem));
        setInventory(list);
        setInventoryHasMore(list.length === inventoryLimit);
      },
      (error: any) => {
        console.error("Firestore Inventory error:", error);
        if (error?.code === 'permission-denied') {
          if (isAdmin) {
            setInventory(getLocalStorageCollection('inventory') as RollItem[]);
          }
        }
      }
    );
    return () => unsubInventory();
  }, [currentUser?.id, currentUser?.role, JSON.stringify(currentUser?.permissions), inventoryLimit, isLocal, listenerRefreshKey]);

  // Refresh helper (mostly handled by onSnapshot, but triggers full check)
  const handleForceRefresh = async () => {
    setLoading(true);
    if (getLocalMode() || isLocal) {
      loadLocalData();
      setLoading(false);
    } else {
      try {
        await seedDatabaseIfEmpty();
        setConnectionErrorReason(null);
        setListenerRefreshKey(prev => prev + 1);
      } catch (e: any) {
        console.error(e);
        const reasonStr = `Error al refrescar conexión: ${e?.message || e}`;
        setConnectionErrorReason(reasonStr);
        loadLocalData();
        setShowConnectionErrorModal(true);
      } finally {
        setLoading(false);
      }
    }
  };

  const getActiveTabComponent = () => {
    switch (activeTab) {
      case 'generate':
        return (
          <PackingListForm
            clients={clients}
            sellers={sellers}
            providers={providers}
            articles={articles}
            inventory={inventory}
            packingLists={packingLists}
            inventoryHasMore={inventoryHasMore}
            onRefresh={handleForceRefresh}
            onPackingListCreated={(pl) => {
              setSelectedPrintList(pl);
              setEditingPackingList(null);
              setIsDuplicate(false);
            }}
            currentOperator={currentOperator}
            editingPackingList={editingPackingList}
            isDuplicate={isDuplicate}
            onCancelEdit={(goToHistory = true) => {
              setEditingPackingList(null);
              setIsDuplicate(false);
              if (goToHistory) {
                setActiveTab('history');
              }
            }}
            isTestMode={isTestMode}
            onToggleTestMode={toggleTestMode}
          />
        );
      case 'history':
        return (
          <PackingListHistory
            packingLists={packingLists}
            clients={clients}
            sellers={sellers}
            providers={providers}
            articles={articles}
            inventory={inventory}
            onRefresh={handleForceRefresh}
            onSelectPrint={(pl) => setSelectedPrintList(pl)}
            onEdit={(pl) => {
              setEditingPackingList(pl);
              setIsDuplicate(false);
              setActiveTab('generate');
            }}
            onDuplicate={(pl) => {
              setEditingPackingList(pl);
              setIsDuplicate(true);
              setActiveTab('generate');
            }}
            initialSearchTerm={historySearchQuery}
            onCreateNew={() => setActiveTab('generate')}
          />
        );
      case 'inventory':
        return (
          <InventoryManager
            inventory={inventory}
            providers={providers}
            articles={articles}
            onRefresh={handleForceRefresh}
            currentOperator={currentOperator}
            initialSearchTerm={inventorySearchQuery}
            hasMore={inventoryHasMore}
            onLoadMore={() => setInventoryLimit(prev => prev + 200)}
          />
        );
      case 'catalogs':
        return (
          <CatalogManager
            clients={clients}
            sellers={sellers}
            providers={providers}
            articles={articles}
            packingLists={packingLists}
            inventory={inventory}
            onRefresh={handleForceRefresh}
            initialTab={catalogInitialTab}
            initialSearchQuery={catalogSearchQuery}
          />
        );
      case 'sales_order':
        return (
          <SalesOrderManager
            clients={clients}
            sellers={sellers}
            articles={articles}
            currentOperator={currentOperator}
            isTestMode={isTestMode}
            onToggleTestMode={toggleTestMode}
          />
        );
      case 'users':
        return (
          <Suspense fallback={
            <div className="flex flex-col justify-center items-center h-80 gap-3 bg-app-surface border border-app-border rounded-lg p-8 shadow-xs">
              <div className="animate-spin rounded-full h-6 w-6 border-t-2 border-b-2 border-app-secondary"></div>
              <p className="text-xs font-semibold text-app-text">Cargando gestión de usuarios...</p>
            </div>
          }>
            <UserManager />
          </Suspense>
        );
      case 'license':
        if (!isLicenseOwner) return null;
        return (
          <Suspense fallback={
            <div className="flex flex-col justify-center items-center h-80 gap-3 bg-app-surface border border-app-border rounded-lg p-8 shadow-xs">
              <div className="animate-spin rounded-full h-6 w-6 border-t-2 border-b-2 border-app-secondary"></div>
              <p className="text-xs font-semibold text-app-text">Cargando panel de licencia...</p>
            </div>
          }>
            <LicenseManager />
          </Suspense>
        );
      default:
        return null;
    }
  };

  const getFormattedDateString = () => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${year}-${month}-${day}_${hours}${minutes}`;
  };

  const handleDownloadBackup = () => {
    if (!isAdmin) {
      toast.error('Acceso denegado: Solo los administradores pueden descargar el respaldo completo de la base de datos.', {
        title: 'Acceso Restringido'
      });
      return;
    }

    const backupData = {
      backupDate: new Date().toISOString(),
      providers,
      articles,
      clients,
      sellers,
      inventory,
      packingLists,
      salesOrders
    };
    
    const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `respaldo_texflow_${getFormattedDateString()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center gap-4 text-white font-sans">
        <div className="w-10 h-10 border-3 border-indigo-500 border-t-transparent rounded-full animate-spin" />
        <p className="text-sm text-slate-400 font-medium tracking-wide">Cargando TexFlow WMS...</p>
      </div>
    );
  }

  if (!currentUser) {
    return <LoginScreen />;
  }

  // Protección crítica de cambio obligatorio de contraseña (solo aplica a cuentas de administrador):
  if (currentUser.role === 'admin' && (mustChangePassword || currentUser.mustChangePassword)) {
    return (
      <div className={`min-h-screen bg-slate-950 flex items-center justify-center p-4 ${theme === 'dark' ? 'dark' : ''}`}>
        <ChangePasswordModal 
          isOpen={true} 
          onClose={() => {}} 
          isForced={true} 
        />
      </div>
    );
  }

  return (
    <div translate="no" className={`h-screen bg-app-bg text-app-text flex flex-col md:flex-row font-sans select-none antialiased notranslate overflow-hidden ${theme === 'dark' ? 'dark' : ''}`}>
      
      {/* Mobile Backdrop Overlay */}
      {isMobileMenuOpen && (
        <div 
          onClick={() => setIsMobileMenuOpen(false)}
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 md:hidden transition-opacity"
          aria-hidden="true"
        />
      )}

      {/* Mobile Slide-Over Navigation Drawer */}
      <aside 
        className={`fixed inset-y-0 left-0 w-72 max-w-[85vw] bg-[#F5F3EE] dark:bg-[#14201F] text-app-text z-50 shadow-2xl flex flex-col md:hidden border-r border-app-border/60 transition-transform duration-300 ease-in-out ${
          isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Mobile Header with Brand & Close Button */}
        <div className="p-4 border-b border-app-border/40 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 via-indigo-600 to-sky-500 text-white shadow-md shadow-indigo-500/20 flex items-center justify-center shrink-0">
              <Warehouse size={19} className="stroke-[1.8]" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm font-bold tracking-tight text-app-text leading-tight truncate">Control Almacén</h1>
              <span className="text-[10px] text-app-text/60 font-mono tracking-wider mt-0.5 block truncate">WMS Enterprise</span>
            </div>
          </div>
          <button
            onClick={() => setIsMobileMenuOpen(false)}
            className="p-2 hover:bg-app-surface border border-app-border/40 rounded-xl text-app-text/70 hover:text-app-text transition cursor-pointer"
            title="Cerrar menú"
          >
            <X size={18} />
          </button>
        </div>

        {/* Mobile Status Indicators */}
        <div className="px-4 py-3 border-b border-app-border/25 bg-app-surface/20 flex flex-col gap-2 shrink-0">
          <button
            onClick={toggleTestMode}
            className={`w-full py-2 px-3 rounded-xl text-xs font-bold transition flex items-center justify-between cursor-pointer border ${
              isTestMode
                ? 'bg-amber-500 text-slate-950 border-amber-600 ring-2 ring-amber-400 font-black'
                : 'bg-app-surface border-app-border/60 text-app-text/80 hover:bg-app-bg'
            }`}
          >
            <span className="flex items-center gap-1.5">
              <span>🧪</span>
              <span className="uppercase tracking-wider">Modo Prueba</span>
            </span>
            <span className={`text-[10px] px-2 py-0.5 rounded-full font-black uppercase ${
              isTestMode ? 'bg-slate-950 text-amber-300 animate-pulse' : 'bg-app-border/50 text-app-text/60'
            }`}>
              {isTestMode ? 'ACTIVO (Quitar)' : 'OFF'}
            </span>
          </button>

          <div className="flex items-center justify-between text-[11px] font-medium text-app-text/75">
            <span>Servidor de Datos:</span>
            {isLocal ? (
              <span className="inline-flex items-center gap-1.5 text-app-primary font-semibold text-[10px] bg-app-primary/10 px-2 py-0.5 rounded-full border border-app-primary/20">
                <span className="h-1.5 w-1.5 rounded-full bg-app-primary animate-pulse"></span>
                Demo Local
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-semibold text-[10px] bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500"></span>
                Sincronizado
              </span>
            )}
          </div>
          <div className="text-[10px] text-app-text/50 font-mono flex items-center justify-between">
            <span>Terminal: wms-client</span>
            <span>v2.6r</span>
          </div>
        </div>

        {/* Mobile Nav Links */}
        <nav className="flex-1 min-h-0 p-3 space-y-1.5 overflow-y-auto">
          <div className="text-[9px] font-bold text-app-text/50 uppercase tracking-widest px-2 mb-2 font-mono">
            Módulos del Sistema
          </div>

          {hasPermission('packingListCreate') && (
            <button
              onClick={() => handleTabChange('generate')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer min-h-[44px] ${
                activeTab === 'generate'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-app-text/75 hover:text-app-text hover:bg-slate-200/60 dark:hover:bg-slate-800/50'
              }`}
            >
              <FileText size={18} className={activeTab === 'generate' ? 'text-white' : 'text-app-text/60'} />
              <span className="truncate">NUEVO PACKING LIST</span>
            </button>
          )}

          {(hasPermission('salesOrdersCreate') || hasPermission('salesOrdersView')) && (
            <button
              onClick={() => handleTabChange('sales_order')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer min-h-[44px] ${
                activeTab === 'sales_order'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-app-text/75 hover:text-app-text hover:bg-slate-200/60 dark:hover:bg-slate-800/50'
              }`}
            >
              <ClipboardList size={18} className={activeTab === 'sales_order' ? 'text-white' : 'text-app-text/60'} />
              <span className="truncate">ÓRDENES DE VENTA</span>
            </button>
          )}

          {(hasPermission('manageArticles') || hasPermission('manageProviders') || hasPermission('manageClients') || hasPermission('manageSellers')) && (
            <button
              onClick={() => handleTabChange('catalogs')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer min-h-[44px] ${
                activeTab === 'catalogs'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-app-text/75 hover:text-app-text hover:bg-slate-200/60 dark:hover:bg-slate-800/50'
              }`}
            >
              <Settings size={18} className={activeTab === 'catalogs' ? 'text-white' : 'text-app-text/60'} />
              <span className="truncate">CATÁLOGOS</span>
            </button>
          )}

          {hasPermission('inventoryView') && (
            <button
              onClick={() => handleTabChange('inventory')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer min-h-[44px] ${
                activeTab === 'inventory'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-app-text/75 hover:text-app-text hover:bg-slate-200/60 dark:hover:bg-slate-800/50'
              }`}
            >
              <Warehouse size={18} className={activeTab === 'inventory' ? 'text-white' : 'text-app-text/60'} />
              <span className="truncate">INVENTARIO</span>
            </button>
          )}

          {hasPermission('packingListHistory') && (
            <button
              onClick={() => handleTabChange('history')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer min-h-[44px] ${
                activeTab === 'history'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-app-text/75 hover:text-app-text hover:bg-slate-200/60 dark:hover:bg-slate-800/50'
              }`}
            >
              <History size={18} className={activeTab === 'history' ? 'text-white' : 'text-app-text/60'} />
              <span className="truncate">HISTORIAL DE DESPACHOS</span>
            </button>
          )}

          {(hasPermission('manageUsers') || currentUser?.role === 'admin') && (
            <button
              onClick={() => handleTabChange('users')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer min-h-[44px] ${
                activeTab === 'users'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-app-text/75 hover:text-app-text hover:bg-slate-200/60 dark:hover:bg-slate-800/50'
              }`}
            >
              <Users size={18} className={activeTab === 'users' ? 'text-white' : 'text-app-text/60'} />
              <span className="truncate">USUARIOS & ACCESOS</span>
            </button>
          )}

          {isLicenseOwner && (
            <button
              onClick={() => handleTabChange('license')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer min-h-[44px] ${
                activeTab === 'license'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-amber-600 dark:text-amber-400 hover:bg-amber-500/10'
              }`}
            >
              <ShieldCheck size={18} className={activeTab === 'license' ? 'text-white' : 'text-amber-500'} />
              <span className="truncate">LICENCIA & VIGENCIA</span>
            </button>
          )}
        </nav>

        {/* Mobile Quick Connection Action */}
        {isLocal && (
          <div className="p-3.5 m-3 bg-app-primary/5 border border-app-primary/20 rounded-xl text-xs text-app-text/80 flex flex-col gap-2 shrink-0">
            <p className="leading-tight text-[10px] text-app-primary">
              <strong>Modo Local Activo:</strong> Los datos se almacenan en este dispositivo.
            </p>
            <button 
              onClick={handleTryConnectCloud}
              className="w-full py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-xl text-[11px] transition uppercase tracking-wider flex items-center justify-center gap-1 cursor-pointer min-h-[38px] shadow-sm"
            >
              <RefreshCw size={12} className="animate-spin-slow" />
              Sincronizar Nube
            </button>
          </div>
        )}

        {/* Mobile User Profile Section */}
        <div className="p-3.5 border-t border-app-border/40 bg-app-surface/30 shrink-0 space-y-2">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-full bg-gradient-to-tr from-indigo-500 to-sky-400 flex items-center justify-center text-white font-bold text-xs shrink-0 shadow-sm ring-2 ring-white/10">
              {currentUser.name.charAt(0).toUpperCase()}
            </div>
            <div className="flex-1 min-w-0">
              <span className="block text-xs font-bold text-app-text truncate">{currentUser.name}</span>
              <span className="block text-[10px] text-app-text/60 font-mono truncate">{currentUser.email}</span>
              <span className="inline-block mt-0.5 text-[9px] uppercase font-bold px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-500 dark:text-indigo-400 border border-indigo-500/20">
                {currentUser.role}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 pt-1">
            {currentUser.role === 'admin' && (
              <button
                type="button"
                onClick={() => {
                  setIsChangePasswordOpen(true);
                  setIsMobileMenuOpen(false);
                }}
                className="flex-1 py-1.5 px-2 bg-app-surface border border-app-border/60 hover:border-app-border rounded-xl text-[11px] font-medium text-app-text/80 hover:text-app-text flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              >
                <Key size={12} />
                <span>Clave</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                logout();
                setIsMobileMenuOpen(false);
              }}
              className={`${currentUser.role === 'admin' ? '' : 'w-full'} py-1.5 px-3 bg-red-500/10 border border-red-500/20 text-red-400 rounded-xl text-[11px] font-medium hover:bg-red-500/20 flex items-center justify-center gap-1 cursor-pointer transition-colors`}
            >
              <LogOut size={12} />
              <span>Salir</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Desktop Sidebar Navigation (Hidden on Mobile) */}
      <aside 
        onMouseEnter={() => {
          if (isSidebarCollapsed) setIsSidebarHovered(true);
        }}
        onMouseLeave={() => {
          if (isSidebarHovered) setIsSidebarHovered(false);
        }}
        className={`hidden md:flex ${
          isSidebarExpanded ? 'md:w-64' : 'md:w-16'
        } transition-all duration-300 ease-in-out bg-[#F5F3EE] dark:bg-[#14201F] text-app-text flex-col shrink-0 border-r border-app-border/60 no-print overflow-y-auto overflow-x-hidden ${
          isSidebarCollapsed && isSidebarHovered ? 'shadow-2xl z-40' : ''
        }`}
      >
        {/* Brand / Logo Header */}
        <div className={`p-4 ${isSidebarExpanded ? 'px-5 py-5' : 'px-2 py-4'} border-b border-app-border/40 flex items-center ${isSidebarExpanded ? 'justify-between' : 'justify-center'} shrink-0 transition-all`}>
          <div className="flex items-center gap-2.5 min-w-0">
            <div 
              onClick={() => {
                if (!isSidebarExpanded) toggleSidebarCollapse();
              }}
              className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 via-indigo-600 to-sky-500 text-white shadow-md shadow-indigo-500/20 flex items-center justify-center shrink-0 cursor-pointer transition-transform hover:scale-105"
              title={!isSidebarExpanded ? "Haga clic para expandir menú" : "Control Almacén"}
            >
              <Warehouse size={19} className="stroke-[1.8]" />
            </div>
            {isSidebarExpanded && (
              <div className="min-w-0 animate-fadeIn">
                <h1 className="text-sm font-bold tracking-tight text-app-text leading-tight truncate">Control Almacén</h1>
                <span className="text-[10px] text-app-text/60 font-mono tracking-wider mt-0.5 block truncate">WMS Enterprise</span>
              </div>
            )}
          </div>

          {/* Dedicated Toggle / Pin button inside sidebar */}
          {isSidebarExpanded && (
            <button
              onClick={toggleSidebarCollapse}
              className="p-1.5 hover:bg-app-surface/80 border border-transparent hover:border-app-border/60 rounded-xl text-app-text/60 hover:text-app-text transition cursor-pointer shrink-0 ml-1"
              title={isSidebarCollapsed ? "Fijar menú lateral abierto" : "Ocultar / Colapsar menú lateral"}
              id="sidebar-collapse-toggle-btn"
            >
              <PanelLeftClose size={15} />
            </button>
          )}
        </div>

        {/* Status Indicators Integrated in Sidebar */}
        <div className={`${isSidebarExpanded ? 'px-5 py-3.5' : 'py-3 px-1'} border-b border-app-border/25 bg-app-surface/20 flex flex-col gap-2 shrink-0 transition-all`}>
          {isSidebarExpanded ? (
            <>
              <div className="flex items-center justify-between text-[11px] font-medium text-app-text/75 animate-fadeIn">
                <span>Servidor de Datos:</span>
                {isLocal ? (
                  <span className="inline-flex items-center gap-1.5 text-app-primary font-semibold text-[10px] bg-app-primary/10 px-2 py-0.5 rounded-full border border-app-primary/20">
                    <span className="h-1.5 w-1.5 rounded-full bg-app-primary animate-pulse"></span>
                    Demo Local
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-semibold text-[10px] bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500"></span>
                    Sincronizado
                  </span>
                )}
              </div>
              <div className="text-[10px] text-app-text/50 font-mono flex items-center justify-between animate-fadeIn">
                <span>Terminal: wms-client</span>
                <span>v2.6r</span>
              </div>
            </>
          ) : (
            <div 
              className="flex justify-center items-center" 
              title={isLocal ? "Servidor: Demo Local" : "Servidor: Sincronizado con la Nube"}
            >
              <span className={`h-2.5 w-2.5 rounded-full ${isLocal ? 'bg-app-primary animate-pulse' : 'bg-emerald-500'} ring-4 ring-app-surface`} />
            </div>
          )}
        </div>

        {/* Sidebar Nav Links */}
        <nav className={`flex-1 min-h-0 ${isSidebarExpanded ? 'p-3.5 space-y-1' : 'p-2 space-y-2'} overflow-y-auto overflow-x-hidden transition-all`}>
          {isSidebarExpanded && (
            <div className="text-[9px] font-bold text-app-text/50 uppercase tracking-widest px-2 mb-2 font-mono animate-fadeIn">
              Módulos del Sistema
            </div>
          )}

          {hasPermission('packingListCreate') && (
            <button
              onClick={() => handleTabChange('generate')}
              className={`w-full flex items-center ${isSidebarExpanded ? 'gap-3 px-3.5 py-2.5 justify-start' : 'justify-center p-2.5'} rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer ${
                activeTab === 'generate'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-app-text/70 hover:text-app-text hover:bg-slate-200/60 dark:hover:bg-slate-800/50'
              }`}
              id="tab-generate"
              title="NUEVO PACKING LIST"
            >
              <FileText size={16} className={activeTab === 'generate' ? 'text-white' : 'text-app-text/60'} />
              {isSidebarExpanded && <span className="truncate">NUEVO PACKING LIST</span>}
            </button>
          )}

          {(hasPermission('salesOrdersCreate') || hasPermission('salesOrdersView')) && (
            <button
              onClick={() => handleTabChange('sales_order')}
              className={`w-full flex items-center ${isSidebarExpanded ? 'gap-3 px-3.5 py-2.5 justify-start' : 'justify-center p-2.5'} rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer ${
                activeTab === 'sales_order'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-app-text/70 hover:text-app-text hover:bg-slate-200/60 dark:hover:bg-slate-800/50'
              }`}
              id="tab-sales-order"
              title="ÓRDENES DE VENTA"
            >
              <ClipboardList size={16} className={activeTab === 'sales_order' ? 'text-white' : 'text-app-text/60'} />
              {isSidebarExpanded && <span className="truncate">ÓRDENES DE VENTA</span>}
            </button>
          )}

          {(hasPermission('manageArticles') || hasPermission('manageProviders') || hasPermission('manageClients') || hasPermission('manageSellers')) && (
            <button
              onClick={() => handleTabChange('catalogs')}
              className={`w-full flex items-center ${isSidebarExpanded ? 'gap-3 px-3.5 py-2.5 justify-start' : 'justify-center p-2.5'} rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer ${
                activeTab === 'catalogs'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-app-text/70 hover:text-app-text hover:bg-slate-200/60 dark:hover:bg-slate-800/50'
              }`}
              id="tab-catalogs"
              title="CATÁLOGOS"
            >
              <Settings size={16} className={activeTab === 'catalogs' ? 'text-white' : 'text-app-text/60'} />
              {isSidebarExpanded && <span className="truncate">CATÁLOGOS</span>}
            </button>
          )}

          {hasPermission('inventoryView') && (
            <button
              onClick={() => handleTabChange('inventory')}
              className={`w-full flex items-center ${isSidebarExpanded ? 'gap-3 px-3.5 py-2.5 justify-start' : 'justify-center p-2.5'} rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer ${
                activeTab === 'inventory'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-app-text/70 hover:text-app-text hover:bg-slate-200/60 dark:hover:bg-slate-800/50'
              }`}
              id="tab-inventory"
              title="INVENTARIO"
            >
              <Warehouse size={16} className={activeTab === 'inventory' ? 'text-white' : 'text-app-text/60'} />
              {isSidebarExpanded && <span className="truncate">INVENTARIO</span>}
            </button>
          )}

          {hasPermission('packingListHistory') && (
            <button
              onClick={() => handleTabChange('history')}
              className={`w-full flex items-center ${isSidebarExpanded ? 'gap-3 px-3.5 py-2.5 justify-start' : 'justify-center p-2.5'} rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer ${
                activeTab === 'history'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-app-text/70 hover:text-app-text hover:bg-slate-200/60 dark:hover:bg-slate-800/50'
              }`}
              id="tab-history"
              title="HISTORIAL DE DESPACHOS"
            >
              <History size={16} className={activeTab === 'history' ? 'text-white' : 'text-app-text/60'} />
              {isSidebarExpanded && <span className="truncate">HISTORIAL DE DESPACHOS</span>}
            </button>
          )}

          {(hasPermission('manageUsers') || currentUser?.role === 'admin') && (
            <button
              onClick={() => handleTabChange('users')}
              className={`w-full flex items-center ${isSidebarExpanded ? 'gap-3 px-3.5 py-2.5 justify-start' : 'justify-center p-2.5'} rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer ${
                activeTab === 'users'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-app-text/70 hover:text-app-text hover:bg-slate-200/60 dark:hover:bg-slate-800/50'
              }`}
              id="tab-users"
              title="USUARIOS & ACCESOS"
            >
              <Users size={16} className={activeTab === 'users' ? 'text-white' : 'text-app-text/60'} />
              {isSidebarExpanded && <span className="truncate">USUARIOS & ACCESOS</span>}
            </button>
          )}

          {isLicenseOwner && (
            <button
              onClick={() => handleTabChange('license')}
              className={`w-full flex items-center ${isSidebarExpanded ? 'gap-3 px-3.5 py-2.5 justify-start' : 'justify-center p-2.5'} rounded-xl text-xs font-semibold tracking-wider transition-all duration-150 cursor-pointer ${
                activeTab === 'license'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-amber-600 dark:text-amber-400 hover:bg-amber-500/10'
              }`}
              id="tab-license"
              title="LICENCIA & VIGENCIA (SOLO DUEÑO)"
            >
              <ShieldCheck size={16} className={activeTab === 'license' ? 'text-white' : 'text-amber-500'} />
              {isSidebarExpanded && <span className="truncate">LICENCIA & VIGENCIA</span>}
            </button>
          )}
        </nav>

        {/* Quick Connection Action for Local DemoFallback */}
        {isLocal && isSidebarExpanded && (
          <div className="p-3.5 m-3 bg-app-primary/5 border border-app-primary/20 rounded-xl text-xs text-app-text/80 flex flex-col gap-2 shrink-0 animate-fadeIn">
            <p className="leading-tight text-[10px] text-app-primary">
              <strong>Modo Local Activo:</strong> Los datos se almacenan de manera local en el navegador.
            </p>
            <button 
              onClick={handleTryConnectCloud}
              className="w-full py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-xl text-[10px] transition uppercase tracking-wider flex items-center justify-center gap-1 cursor-pointer shadow-sm"
            >
              <RefreshCw size={10} className="animate-spin-slow" />
              Sincronizar Nube
            </button>
          </div>
        )}

        {/* User Account / Operator Section - Embedded in Sidebar Footer */}
        <div className={`${isSidebarExpanded ? 'p-3.5' : 'p-2 py-3 flex justify-center'} border-t border-app-border/40 bg-app-surface/30 shrink-0 transition-all`}>
          <div className={`flex items-center ${isSidebarExpanded ? 'gap-3' : 'justify-center'}`}>
            <div 
              className={`h-9 w-9 rounded-full bg-gradient-to-tr from-indigo-500 to-sky-400 text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-sm ring-2 ring-white/10 ${currentUser.role === 'admin' ? 'cursor-pointer transition-transform hover:scale-105' : ''}`}
              title={currentUser.role === 'admin' ? `Usuario activo: ${currentUser.name} (${currentUser.email}) — Clic para cambiar clave` : `Usuario activo: ${currentUser.name} (${currentUser.email})`}
              onClick={() => {
                if (currentUser.role === 'admin') {
                  setIsChangePasswordOpen(true);
                }
              }}
            >
              {currentUser.name.charAt(0).toUpperCase()}
            </div>
            {isSidebarExpanded && (
              <div className="flex-1 min-w-0 animate-fadeIn">
                <div className="flex items-center justify-between">
                  <span className="block text-xs font-bold text-app-text truncate max-w-[125px]">{currentUser.name}</span>
                  <button
                    type="button"
                    onClick={logout}
                    title="Cerrar Sesión"
                    className="text-red-400/80 hover:text-red-400 p-1 rounded-lg hover:bg-red-500/10 transition-colors cursor-pointer"
                  >
                    <LogOut size={13} />
                  </button>
                </div>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <span className="text-[9px] uppercase font-bold px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-500 dark:text-indigo-400 border border-indigo-500/20">
                    {currentUser.role}
                  </span>
                  {currentUser.role === 'admin' && (
                    <button
                      type="button"
                      onClick={() => setIsChangePasswordOpen(true)}
                      className="text-[10px] text-app-text/50 hover:text-app-text hover:underline cursor-pointer"
                    >
                      Clave
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Main Container - Structured Workspace (Takes 100% full screen on mobile) */}
      <div className={`flex-1 min-w-0 bg-app-bg flex flex-col h-full overflow-hidden ${theme === 'dark' ? 'dark' : ''} ${selectedPrintList ? 'no-print' : ''} ${isTestMode ? 'ring-4 ring-amber-500/70 border-l-4 border-amber-500' : ''}`}>
        
        {/* Top Header Bar (no-print) - Static & Compact with Glassmorphism */}
        <header className={`sticky top-0 z-30 ${isTestMode ? 'bg-amber-500/15 border-b-2 border-amber-500 shadow-md shadow-amber-500/10' : 'bg-app-surface/85 border-b border-app-border/40 shadow-xs'} backdrop-blur-md px-3 sm:px-6 py-2.5 sm:py-3 flex justify-between items-center gap-2 sm:gap-3 no-print shrink-0 transition-colors`}>
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            {/* Mobile Hamburger Button */}
            <button
              onClick={() => setIsMobileMenuOpen(true)}
              className="p-2 hover:bg-app-bg text-app-text/80 hover:text-app-text border border-app-border/60 hover:border-app-border rounded-xl transition flex md:hidden items-center justify-center cursor-pointer shadow-2xs shrink-0 min-h-[38px] min-w-[38px]"
              title="Abrir menú de navegación"
              id="mobile-menu-open-btn"
            >
              <Menu size={18} />
            </button>

            {/* Desktop Sidebar Toggle Button */}
            <button
              onClick={toggleSidebarCollapse}
              className="p-1.5 hover:bg-app-bg text-app-text/70 hover:text-app-text border border-app-border/60 hover:border-app-border rounded-xl transition hidden md:flex items-center justify-center cursor-pointer shadow-2xs shrink-0"
              title={isSidebarCollapsed ? "Mostrar / Expandir panel lateral fijo" : "Ocultar / Colapsar panel lateral"}
              id="global-sidebar-toggle-btn"
            >
              {isSidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[8px] sm:text-[9px] font-bold text-app-text/50 uppercase tracking-widest truncate font-mono">
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse" />
                <span>SISTEMA DE CONTROL Y DESPACHOS</span>
              </div>
              <h2 className="text-sm sm:text-base font-bold text-app-text tracking-tight mt-0.5 truncate flex items-center gap-2">
                <span>
                  {activeTab === 'generate' && "Nuevo Packing List"}
                  {activeTab === 'sales_order' && "Órdenes de Venta"}
                  {activeTab === 'catalogs' && "Catálogos"}
                  {activeTab === 'inventory' && "Inventario"}
                  {activeTab === 'history' && "Historial de Despachos"}
                  {activeTab === 'users' && "Gestión de Usuarios y Accesos"}
                  {activeTab === 'license' && "Licencia de Uso y Renovación"}
                </span>
                {isTestMode && (
                  <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-500 text-slate-950 uppercase tracking-widest animate-pulse">
                    En Ensayo
                  </span>
                )}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* Quick Search Trigger Bar (Icon + Text + Ctrl+K Badge) */}
            <button
              onClick={() => setIsSearchOpen(true)}
              className="hidden sm:flex items-center gap-2.5 px-3 py-1.5 rounded-xl bg-app-bg/70 hover:bg-app-bg border border-app-border/60 hover:border-app-border text-app-text/60 hover:text-app-text text-xs transition-all shadow-2xs group cursor-pointer min-h-[36px]"
              title="Buscar en todo el sistema (Ctrl+K)"
              id="global-search-trigger-btn"
            >
              <Search size={14} className="text-app-text/50 group-hover:text-indigo-500 transition-colors" />
              <span className="hidden md:inline font-normal text-app-text/60 text-xs">Buscar despacho, rollo, cliente...</span>
              <kbd className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-mono font-medium rounded-md bg-app-surface border border-app-border/80 text-app-text/50 shadow-2xs">
                Ctrl K
              </kbd>
            </button>
            <button
              onClick={() => setIsSearchOpen(true)}
              className="flex sm:hidden p-2 rounded-xl hover:bg-app-bg text-app-text/70 hover:text-app-text border border-app-border/60 transition cursor-pointer min-h-[36px] min-w-[36px] items-center justify-center"
              title="Buscar (Ctrl+K)"
            >
              <Search size={15} />
            </button>

            {/* Modo Prueba Toggle Button */}
            <button
              onClick={toggleTestMode}
              className={`px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer min-h-[36px] border ${
                isTestMode
                  ? 'bg-amber-500 hover:bg-amber-600 text-slate-950 border-amber-600 ring-2 ring-amber-400 shadow-md font-black animate-pulse'
                  : 'bg-app-surface hover:bg-app-bg text-app-text/75 hover:text-app-text border-app-border/60 hover:border-app-border'
              }`}
              title={isTestMode ? "Modo Prueba ACTIVO (Haga clic para desactivar)" : "Activar Modo Prueba (Para probar sin guardar ni alterar correlativos)"}
              id="test-mode-toggle-btn"
            >
              <span className="text-sm">🧪</span>
              <span className="text-[10px] sm:text-[11px] uppercase tracking-wider font-extrabold hidden xs:inline">
                {isTestMode ? 'PRUEBA ACTIVA' : 'MODO PRUEBA'}
              </span>
              {isTestMode ? (
                <span className="h-2 w-2 rounded-full bg-slate-950" />
              ) : (
                <span className="text-[9px] font-mono text-app-text/40 hidden sm:inline">OFF</span>
              )}
            </button>

            {/* Developer Business Rules & Health Monitor */}
            <Suspense fallback={null}>
              <DevRulesMonitor data={{ inventory, packingLists, articles, providers, clients, sellers, salesOrders }} />
            </Suspense>

            {/* Theme Toggle Button */}
            <button
              onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
              className="p-2 hover:bg-app-bg text-app-text/70 hover:text-app-text border border-app-border/60 hover:border-app-border rounded-xl transition-all flex items-center justify-center cursor-pointer min-h-[36px] min-w-[36px]"
              title={theme === 'light' ? "Cambiar a modo oscuro" : "Cambiar a modo claro"}
              id="theme-toggle-btn"
            >
              {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
            </button>

            {/* Sincronizar Base de Datos Button */}
            <button
              onClick={handleForceRefresh}
              className="p-2 hover:bg-app-bg text-app-text/70 hover:text-app-text border border-app-border/60 hover:border-app-border rounded-xl transition-all cursor-pointer min-h-[36px] min-w-[36px] flex items-center justify-center"
              title="Sincronizar base de datos"
            >
              <RefreshCw size={13} className={loading ? "animate-spin text-app-secondary" : ""} />
            </button>
            
            <div className="text-right hidden xl:block font-mono text-[10px] text-app-text/50 border-l border-app-border/60 pl-3">
              {new Date().toLocaleDateString('es-ES', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' })}
            </div>

            {/* User Account Menu Dropdown */}
            <div ref={userMenuRef} className="relative border-l border-app-border/60 pl-1.5 sm:pl-2">
              <button
                type="button"
                onClick={() => setIsUserMenuOpen(!isUserMenuOpen)}
                className="flex items-center gap-2 p-1 sm:px-2.5 sm:py-1 rounded-xl bg-app-surface border border-app-border/70 hover:bg-app-bg hover:border-app-border transition-all cursor-pointer text-left shadow-2xs"
              >
                <div className="w-7 h-7 rounded-full bg-gradient-to-tr from-indigo-500 to-sky-400 text-white flex items-center justify-center font-bold text-xs shrink-0 shadow-xs ring-1 ring-white/10">
                  {currentUser.name.charAt(0).toUpperCase()}
                </div>
                <div className="hidden lg:block text-left">
                  <div className="text-xs font-semibold text-app-text leading-tight truncate max-w-[110px]">
                    {currentUser.name}
                  </div>
                  <div className="text-[9px] text-app-text/60 uppercase font-mono">
                    {currentUser.role}
                  </div>
                </div>
                <ChevronDown size={13} className="text-app-text/50 hidden sm:block" />
              </button>

              {isUserMenuOpen && (
                <div 
                  className="absolute right-0 top-full mt-2 w-60 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl py-2 z-50 text-xs animate-in fade-in slide-in-from-top-2 duration-150"
                  onClick={() => setIsUserMenuOpen(false)}
                >
                  <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800">
                    <div className="font-bold text-slate-900 dark:text-white truncate">{currentUser.name}</div>
                    <div className="text-slate-500 dark:text-slate-400 font-mono text-[11px] truncate">{currentUser.email}</div>
                    <div className="mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 text-[10px] font-semibold uppercase">
                      <ShieldCheck size={10} />
                      {currentUser.role}
                    </div>
                  </div>

                  {(hasPermission('manageUsers') || currentUser.role === 'admin') && (
                    <div className="py-1">
                      <button
                        type="button"
                        onClick={() => {
                          handleTabChange('users');
                          setIsUserMenuOpen(false);
                        }}
                        className="w-full px-4 py-2 flex items-center gap-2.5 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80 hover:text-slate-900 dark:hover:text-white transition-colors text-left cursor-pointer"
                      >
                        <Users size={14} className="text-indigo-500 dark:text-indigo-400" />
                        <span>Gestión de Usuarios</span>
                      </button>

                      {isLicenseOwner && (
                        <button
                          type="button"
                          onClick={() => {
                            handleTabChange('license');
                            setIsUserMenuOpen(false);
                          }}
                          className="w-full px-4 py-2 flex items-center gap-2.5 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 transition-colors text-left cursor-pointer font-semibold"
                        >
                          <ShieldCheck size={14} className="text-amber-500" />
                          <span>Licencia de Uso</span>
                        </button>
                      )}

                      {currentUser.role === 'admin' && (
                        <button
                          type="button"
                          onClick={() => {
                            setIsChangePasswordOpen(true);
                            setIsUserMenuOpen(false);
                          }}
                          className="w-full px-4 py-2 flex items-center gap-2.5 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80 hover:text-slate-900 dark:hover:text-white transition-colors text-left cursor-pointer"
                        >
                          <Key size={14} className="text-amber-500 dark:text-amber-400" />
                          <span>Cambiar mi contraseña</span>
                        </button>
                      )}
                    </div>
                  )}

                  <div className="pt-1 border-t border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => {
                        logout();
                        setIsUserMenuOpen(false);
                      }}
                      className="w-full px-4 py-2 flex items-center gap-2.5 text-red-500 dark:text-red-400 hover:bg-red-500/10 transition-colors text-left cursor-pointer font-medium"
                    >
                      <LogOut size={14} />
                      <span>Cerrar Sesión</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Global Banner for Test Mode */}
        {isTestMode && (
          <div className="bg-amber-500 text-slate-950 px-3 sm:px-6 py-2 text-xs font-bold flex items-center justify-between shadow-md border-b-2 border-amber-600 no-print animate-fadeIn z-20 shrink-0">
            <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
              <span className="p-1 bg-slate-950 text-amber-300 rounded text-[10px] sm:text-xs font-mono font-black shrink-0">
                PRUEBA
              </span>
              <span className="font-black uppercase tracking-wider text-[11px] sm:text-xs shrink-0">
                ESTÁ EN MODO PRUEBA:
              </span>
              <span className="font-semibold text-[11px] sm:text-xs truncate">
                No se guardará en la base de datos ni se alterará ningún correlativo ni inventario.
              </span>
            </div>
            <button
              onClick={toggleTestMode}
              className="ml-2 px-3 py-1 bg-slate-950 hover:bg-slate-900 text-amber-300 hover:text-white rounded font-black text-[10px] sm:text-[11px] transition cursor-pointer shrink-0 uppercase tracking-wider shadow-xs"
              title="Haga clic para volver al modo normal"
            >
              Quitar Modo Prueba ✕
            </button>
          </div>
        )}

        {/* Content Body Wrapper */}
        <main className="flex-1 min-h-0 p-5 sm:p-7 overflow-y-auto space-y-5 transition-all">
          {/* Admin-only License Control Strip (shown to owner when enforced = false and more than 7 days remain) */}
          {!isLocal &&
            isLicenseOwner &&
            hasLicenseDoc &&
            !licenseEnforced &&
            !dismissedInfoLicenseBanner &&
            (licenseDaysRemaining === null || licenseDaysRemaining > 7) && (
            <section
              id="license-info-banner"
              aria-label="Resumen de licencia para administrador"
              className="no-print bg-app-surface border border-app-border rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                <div className="w-8 h-8 rounded-lg bg-app-bg border border-app-border flex items-center justify-center shrink-0 text-app-primary">
                  <ShieldCheck size={16} />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-app-text">
                    Control de licencia · Vista exclusiva de administrador
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-app-text/70 mt-0.5 tabular-nums">
                    <span>
                      {licenseDaysRemaining !== null && licenseDaysRemaining <= 0
                        ? 'Fecha cumplida (lista para activar bloqueo)'
                        : 'Modo informativo (sin bloqueo)'}
                    </span>
                    {licenseValidUntil && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          Vencimiento:{' '}
                          <strong className="font-mono text-app-text">
                            {licenseValidUntil.toLocaleDateString('es-PE')}
                          </strong>
                        </span>
                      </>
                    )}
                    {licenseDaysRemaining !== null && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            licenseDaysRemaining <= 0
                              ? 'font-semibold text-amber-600 dark:text-amber-400'
                              : licenseDaysRemaining <= 7
                              ? 'font-semibold text-amber-600 dark:text-amber-400'
                              : ''
                          }
                        >
                          {licenseDaysRemaining > 0
                            ? `Faltan ${licenseDaysRemaining} día(s)`
                            : licenseDaysRemaining === 0
                            ? 'Vence hoy'
                            : `Venció hace ${Math.abs(licenseDaysRemaining)} día(s)`}
                        </span>
                      </>
                    )}
                    {licenseContactInfo && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="truncate max-w-[220px]">
                          Contacto: <span className="font-mono">{licenseContactInfo}</span>
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleTabChange('license')}
                  className="px-3 py-1.5 rounded-lg bg-app-primary hover:bg-app-primary/90 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  Gestionar licencia
                </button>
                <button
                  type="button"
                  onClick={() => setDismissedInfoLicenseBanner(true)}
                  className="p-1.5 rounded-lg text-app-text/55 hover:text-app-text hover:bg-app-bg border border-transparent hover:border-app-border transition-colors cursor-pointer shrink-0"
                  title="Ocultar aviso en esta sesión"
                  aria-label="Ocultar aviso de licencia en esta sesión"
                >
                  <X size={14} />
                </button>
              </div>
            </section>
          )}

          {!isLocal &&
            hasLicenseDoc &&
            licenseState === 'active' &&
            licenseDaysRemaining !== null &&
            licenseDaysRemaining >= 0 &&
            licenseDaysRemaining <= 7 && (
            <AlertBanner
              type="warning"
              id="license-expiring-banner"
              title={`Licencia próxima a vencer (${
                licenseDaysRemaining === 0
                  ? 'vence hoy'
                  : licenseDaysRemaining === 1
                  ? 'falta 1 día'
                  : `faltan ${licenseDaysRemaining} días`
              })`}
              message={
                <div className="space-y-1">
                  <p>
                    La licencia de uso vence el{' '}
                    <strong>{licenseValidUntil ? licenseValidUntil.toLocaleDateString('es-PE') : ''}</strong>.
                    {licenseEnforced
                      ? ' Si no se renueva a tiempo, al vencer y terminar el período de gracia no podrás realizar cambios en el sistema.'
                      : ' Si se activa el control tras el vencimiento, no podrás realizar cambios en el sistema.'}
                  </p>
                  <p className="font-semibold">
                    Comunícate con el correo: <span className="font-mono">{resolvedLicenseContact}</span>
                  </p>
                </div>
              }
              action={
                isLicenseOwner
                  ? { label: 'Gestionar licencia', onClick: () => handleTabChange('license') }
                  : undefined
              }
            />
          )}

          {!isLocal &&
            hasLicenseDoc &&
            ((licenseEnforced && licenseState === 'grace') ||
              (!licenseEnforced && licenseDaysRemaining !== null && licenseDaysRemaining < 0)) && (
            <AlertBanner
              type="error"
              id="license-grace-banner"
              className="border-red-500/60 bg-red-500/15"
              title={
                licenseEnforced
                  ? `Licencia vencida — Período de gracia (${
                      (licenseGraceDaysRemaining ?? licenseGraceDays) === 1
                        ? 'queda 1 día'
                        : `quedan ${licenseGraceDaysRemaining ?? licenseGraceDays} días`
                    })`
                  : `Licencia vencida (${licenseValidUntil ? licenseValidUntil.toLocaleDateString('es-PE') : 'fecha cumplida'})`
              }
              message={
                <div className="space-y-1.5">
                  <p>
                    La licencia venció el{' '}
                    <strong>{licenseValidUntil ? licenseValidUntil.toLocaleDateString('es-PE') : ''}</strong>.
                    {licenseEnforced ? (
                      <>
                        {' '}
                        Estás dentro de los <strong>{licenseGraceDays}</strong> días de gracia; si no se renueva,
                        al finalizar pasarás a solo lectura y <strong>no podrás realizar cambios</strong>.
                      </>
                    ) : (
                      <>
                        {' '}
                        La fecha de vigencia ya expiró; si se aplica el bloqueo de licencia no podrás realizar cambios.
                      </>
                    )}
                  </p>
                  <div className="px-2.5 py-1.5 rounded bg-red-100/80 dark:bg-red-950/60 border border-red-300/60 dark:border-red-800/60 font-semibold">
                    Comunícate con el correo: <span className="font-mono">{resolvedLicenseContact}</span>
                  </div>
                </div>
              }
              action={
                isLicenseOwner
                  ? { label: 'Extender 30 días', onClick: () => handleTabChange('license') }
                  : undefined
              }
            />
          )}

          {!isLocal && hasLicenseDoc && licenseEnforced && licenseState === 'readonly' && (
            <AlertBanner
              type="error"
              id="license-readonly-banner"
              className="border-red-500/60 bg-red-500/15"
              title={isLicenseOwner ? 'Licencia vencida — Empresa en modo solo lectura' : 'Licencia vencida — No podrás realizar cambios'}
              message={
                <div className="space-y-1.5">
                  <p>
                    {isLicenseOwner
                      ? 'La licencia superó la fecha de vigencia y el período de gracia. Los usuarios de la empresa solo pueden consultar, imprimir y exportar; tu cuenta de dueño permanece habilitada para renovarla.'
                      : 'La licencia del sistema venció y superó el período de gracia. No podrás realizar cambios (crear, editar, anular ni eliminar); solo puedes consultar registros, imprimir y exportar a PDF/Excel.'}
                  </p>
                  <div className="px-2.5 py-1.5 rounded bg-red-100/80 dark:bg-red-950/60 border border-red-300/60 dark:border-red-800/60 font-semibold">
                    Comunícate con el correo para renovar: <span className="font-mono">{resolvedLicenseContact}</span>
                  </div>
                </div>
              }
              action={
                isLicenseOwner
                  ? { label: 'Ir a Licencia (Extender 30 días)', onClick: () => handleTabChange('license') }
                  : undefined
              }
            />
          )}

          {connectionErrorReason && (
            <AlertBanner
              type="warning"
              message={`No se pudo conectar a la nube de Firestore. Motivo: ${connectionErrorReason}`}
              onClose={() => setConnectionErrorReason(null)}
            />
          )}

          {loading ? (
            <div className="flex flex-col justify-center items-center h-80 gap-3 bg-app-surface border border-app-border rounded-lg p-8 shadow-xs">
              <div className="animate-spin rounded-full h-6 w-6 border-t-2 border-b-2 border-app-secondary"></div>
              <p className="text-xs font-semibold text-app-text">Sincronizando base de datos en tiempo real...</p>
              <p className="text-[10px] text-app-text/50 font-mono">Cargando módulos de WMS Enterprise</p>
            </div>
          ) : (
            <Suspense fallback={
              <div className="flex flex-col justify-center items-center h-80 gap-3 bg-app-surface border border-app-border rounded-lg p-8 shadow-xs">
                <div className="animate-spin rounded-full h-6 w-6 border-2 border-app-primary border-t-transparent"></div>
                <p className="text-xs font-semibold text-app-text">Cargando módulo...</p>
              </div>
            }>
              {getActiveTabComponent()}
            </Suspense>
          )}
        </main>

        {/* High Density Status Bar - Bottom (no-print) */}
        <footer className="bg-app-surface text-app-text/50 px-6 py-2.5 text-[9px] flex flex-wrap justify-between items-center border-t border-app-border no-print font-mono">
          {isAdmin ? (
            <span className="flex items-center gap-2 flex-wrap">
              <span className="h-1.5 w-1.5 rounded-full bg-app-secondary animate-pulse"></span>
              WMS Mode: {isLocal ? "Local Demo Offline" : "Firestore Production DB"} • LiveSync • TLS Secure
              <button
                onClick={handleDownloadBackup}
                className="ml-3 px-2 py-0.5 bg-app-primary hover:bg-app-primary/95 text-white font-semibold rounded text-[8px] uppercase tracking-wider flex items-center gap-1 cursor-pointer transition duration-150 shadow-xs border border-app-primary"
                title="Descargar un respaldo completo de la base de datos en formato JSON"
              >
                <Download size={8} />
                Descargar Respaldo Completo
              </button>
              {isLocal && hasPendingSync && (
                <button
                  onClick={handleSyncLocalData}
                  disabled={isSyncing || isLicenseReadOnly}
                  className="ml-3 px-2 py-0.5 bg-app-primary hover:bg-app-primary/95 text-white font-semibold rounded text-[8px] uppercase tracking-wider flex items-center gap-1 cursor-pointer transition duration-150 disabled:opacity-50"
                >
                  {isSyncing ? (
                    <>
                      <RefreshCw size={8} className="animate-spin" />
                      Sincronizando...
                    </>
                  ) : (
                    <>
                      <CloudLightning size={8} />
                      Subir Datos Locales a la Nube
                    </>
                  )}
                </button>
              )}
            </span>
          ) : (
            <span className="flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500"></span>
              <span>Terminal Operativa Conectada</span>
            </span>
          )}
          <span className="uppercase tracking-wider">
            © 2026 Sistema WMS • Almacén y Logística
          </span>
        </footer>
      </div>

      {/* Printable Dual Copy Popup Modal Overlay */}
      {selectedPrintList && (
        <Suspense fallback={null}>
          <PrintPackingList
            packingList={selectedPrintList}
            clients={clients}
            sellers={sellers}
            providers={providers}
            articles={articles}
            onClose={() => setSelectedPrintList(null)}
            onEdit={!isLicenseReadOnly ? (pl) => {
              setSelectedPrintList(null);
              setEditingPackingList(pl);
              setIsDuplicate(false);
              setActiveTab('generate');
            } : undefined}
          />
        </Suspense>
      )}

      {/* Quick Search Global Command Palette */}
      {isSearchOpen && (
        <Suspense fallback={null}>
          <QuickSearchPalette
            isOpen={isSearchOpen}
            onClose={() => setIsSearchOpen(false)}
            clients={clients}
            articles={articles}
            packingLists={packingLists}
            inventory={inventory}
            onSelectResult={handleSelectSearchResult}
          />
        </Suspense>
      )}

      {/* Cloud Connection Error / Timeout Modal Overlay */}
      {showConnectionErrorModal && (
        <div translate="no" className="fixed inset-0 bg-app-bg/80 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fade-in no-print notranslate">
          <div className="bg-app-surface border border-app-border rounded-xl w-full max-w-md shadow-2xl overflow-hidden animate-slide-up text-app-text">
            <div className="bg-app-primary/10 border-b border-app-border p-5 flex items-start gap-3.5">
              <div className="bg-app-primary/20 text-app-primary p-2.5 rounded-lg shrink-0 border border-app-primary/20">
                <CloudLightning size={20} className="stroke-[2] animate-pulse" />
              </div>
              <div>
                <h4 className="text-xs font-extrabold text-app-text uppercase tracking-wider">CONEXIÓN NO DISPONIBLE</h4>
                <p className="text-[10px] font-bold text-app-primary uppercase tracking-widest mt-0.5">SISTEMA CONTROL ALMACÉN</p>
              </div>
            </div>
            
            <div className="p-6 space-y-4">
              {connectionErrorReason && (
                <div className="bg-app-warning/10 border border-app-warning/30 rounded-lg p-3 text-xs text-app-warning">
                  <span className="font-bold block uppercase text-[10px] tracking-wider mb-1">Motivo detectado:</span>
                  <p className="font-mono text-[11px] font-semibold">{connectionErrorReason}</p>
                </div>
              )}

              <p className="text-xs font-semibold leading-relaxed text-app-text">
                No se pudo establecer conexión con la base de datos en la nube. Puedes reintentar la conexión o elegir trabajar en modo local con los datos guardados en este navegador.
              </p>
              <div className="bg-app-bg border border-app-border rounded-lg p-3 text-[10px] text-app-text/70 leading-normal font-mono">
                <span className="block font-bold text-app-text uppercase mb-1 tracking-wider text-[9px]">Aviso de sincronización:</span>
                Al trabajar en modo local, los datos de catálogos y despachos se almacenarán únicamente en el almacenamiento del navegador (localStorage) y no se sincronizarán con los demás dispositivos.
              </div>
            </div>
            
            <div className="bg-app-bg/60 px-6 py-4 border-t border-app-border flex flex-col gap-2.5 sm:flex-row justify-end">
              <button
                onClick={handleTryConnectCloud}
                className="px-4 py-2 bg-app-primary hover:bg-app-primary/90 text-white rounded-lg text-xs font-extrabold transition flex items-center justify-center gap-1.5 cursor-pointer shadow-sm border border-app-primary uppercase tracking-wider"
              >
                <RefreshCw size={11} className="animate-spin-slow" />
                Reintentar
              </button>
              <button
                onClick={handleChooseLocalMode}
                className="px-4 py-2 bg-app-secondary hover:bg-app-secondary/90 text-white rounded-lg text-xs font-extrabold transition flex items-center justify-center cursor-pointer shadow-sm uppercase tracking-wider text-center"
              >
                Trabajar en modo local (los datos no se sincronizarán)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Synchronization Status Modal */}
      {syncResultModal && syncResultModal.isOpen && (
        <div translate="no" className="fixed inset-0 bg-app-bg/80 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fade-in no-print notranslate">
          <div className="bg-app-surface border border-app-border rounded-xl w-full max-w-md shadow-2xl overflow-hidden animate-slide-up text-app-text">
            <div className={`border-b border-app-border p-5 flex items-start gap-3.5 ${syncResultModal.success ? 'bg-app-secondary/10' : 'bg-red-500/10'}`}>
              <div className={`p-2.5 rounded-lg shrink-0 border ${syncResultModal.success ? 'bg-app-secondary/20 text-app-secondary border-app-secondary/20' : 'bg-red-500/20 text-red-500 border-red-500/20'}`}>
                {syncResultModal.success ? (
                  <RefreshCw size={20} className="stroke-[2]" />
                ) : (
                  <CloudLightning size={20} className="stroke-[2] animate-bounce" />
                )}
              </div>
              <div>
                <h4 className="text-xs font-extrabold text-app-text uppercase tracking-wider">
                  {syncResultModal.success ? 'Sincronización Exitosa' : 'Error de Sincronización'}
                </h4>
                <p className={`text-[10px] font-bold uppercase tracking-widest mt-0.5 ${syncResultModal.success ? 'text-app-secondary' : 'text-red-500'}`}>
                  {syncResultModal.success ? 'DATOS SUBIDOS A FIRESTORE' : 'PROCESO DETENIDO'}
                </p>
              </div>
            </div>
            
            <div className="p-6 space-y-4">
              <AlertBanner
                type={syncResultModal.success ? "success" : "error"}
                message={syncResultModal.message}
              />
              
              {syncResultModal.success && syncResultModal.counts && (
                <div className="bg-app-bg border border-app-border rounded-lg p-4 text-[11px] leading-relaxed font-mono space-y-1.5">
                  <span className="block font-bold text-app-text uppercase mb-2 tracking-wider text-[9px]">Registros Sincronizados:</span>
                  <div className="flex justify-between border-b border-app-border/40 pb-1">
                    <span>Proveedores:</span>
                    <span className="font-bold text-app-secondary">{syncResultModal.counts.providers}</span>
                  </div>
                  <div className="flex justify-between border-b border-app-border/40 pb-1">
                    <span>Artículos:</span>
                    <span className="font-bold text-app-secondary">{syncResultModal.counts.articles}</span>
                  </div>
                  <div className="flex justify-between border-b border-app-border/40 pb-1">
                    <span>Clientes:</span>
                    <span className="font-bold text-app-secondary">{syncResultModal.counts.clients}</span>
                  </div>
                  <div className="flex justify-between border-b border-app-border/40 pb-1">
                    <span>Vendedores:</span>
                    <span className="font-bold text-app-secondary">{syncResultModal.counts.sellers}</span>
                  </div>
                  <div className="flex justify-between border-b border-app-border/40 pb-1">
                    <span>Inventario de Rollos:</span>
                    <span className="font-bold text-app-secondary">{syncResultModal.counts.inventory}</span>
                  </div>
                  <div className="flex justify-between border-b border-app-border/40 pb-1">
                    <span>Packing Lists:</span>
                    <span className="font-bold text-app-secondary">{syncResultModal.counts.packinglists}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Órdenes de Venta:</span>
                    <span className="font-bold text-app-secondary">{syncResultModal.counts.sales_orders ?? 0}</span>
                  </div>
                </div>
              )}
            </div>
            
            <div className="bg-app-bg/60 px-6 py-4 border-t border-app-border flex justify-end">
              <button
                onClick={() => {
                  const succeeded = syncResultModal.success;
                  setSyncResultModal(null);
                  if (succeeded) {
                    setLocalMode(false);
                    setIsLocal(false);
                    setLoading(true);
                    window.location.reload();
                  }
                }}
                className={`px-5 py-2.5 rounded-lg text-xs font-extrabold transition cursor-pointer shadow-sm uppercase tracking-wider ${
                  syncResultModal.success 
                    ? 'bg-app-secondary hover:bg-app-secondary/90 text-white' 
                    : 'bg-red-500 hover:bg-red-600 text-white'
                }`}
              >
                {syncResultModal.success ? 'Aceptar y Reconectar' : 'Cerrar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Change Password Modal (Exclusivo para Administradores) */}
      {currentUser.role === 'admin' && (
        <ChangePasswordModal 
          isOpen={isChangePasswordOpen || mustChangePassword} 
          onClose={() => setIsChangePasswordOpen(false)} 
          isForced={mustChangePassword}
        />
      )}

      {/* Ventana emergente de licencia al iniciar sesión (<=7 días antes, período de gracia o vencida) */}
      {(() => {
        if (isLocal || !hasLicenseDoc || !currentUser) return null;

        let stage: 'upcoming_7d' | 'grace' | 'overdue_info' | 'readonly' | null = null;
        if (licenseEnforced && licenseState === 'readonly') {
          stage = 'readonly';
        } else if (licenseEnforced && licenseState === 'grace') {
          stage = 'grace';
        } else if (!licenseEnforced && licenseDaysRemaining !== null && licenseDaysRemaining < 0) {
          stage = 'overdue_info';
        } else if (
          licenseState === 'active' &&
          licenseDaysRemaining !== null &&
          licenseDaysRemaining >= 0 &&
          licenseDaysRemaining <= 7
        ) {
          stage = 'upcoming_7d';
        }

        if (!stage) return null;

        const modalKey =
          stage === 'readonly'
            ? `${currentUser.id}:readonly`
            : stage === 'grace'
            ? `${currentUser.id}:grace:${licenseGraceDaysRemaining ?? licenseGraceDays}`
            : stage === 'overdue_info'
            ? `${currentUser.id}:overdue:${Math.abs(licenseDaysRemaining ?? 0)}`
            : `${currentUser.id}:upcoming:${licenseDaysRemaining}`;

        if (dismissedLicenseModalKey === modalKey) return null;

        const isRedAlert = stage === 'readonly' || stage === 'grace' || stage === 'overdue_info';
        const validDateText = licenseValidUntil ? licenseValidUntil.toLocaleDateString('es-PE') : '';
        const graceRem = licenseGraceDaysRemaining ?? licenseGraceDays;

        const title =
          stage === 'readonly'
            ? isLicenseOwner
              ? 'Licencia vencida (Solo lectura)'
              : 'Licencia vencida — No podrás realizar cambios'
            : stage === 'grace'
            ? `Licencia vencida — Queda${graceRem === 1 ? '' : 'n'} ${graceRem} día${graceRem === 1 ? '' : 's'} de gracia`
            : stage === 'overdue_info'
            ? 'Licencia vencida'
            : licenseDaysRemaining === 0
            ? '¡La licencia vence hoy!'
            : licenseDaysRemaining === 1
            ? 'Falta 1 día para vencerse la licencia'
            : `Faltan ${licenseDaysRemaining} días para vencerse la licencia`;

        const subtitle = isRedAlert ? 'ADVERTENCIA URGENTE DE LICENCIA' : 'AVISO DE PRÓXIMO VENCIMIENTO';

        const dismissModal = () => {
          setDismissedLicenseModalKey(modalKey);
          try {
            sessionStorage.setItem('wms_license_modal_dismissed', modalKey);
          } catch {}
        };

        return (
          <div
            id="license-alert-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="license-alert-modal-title"
            className="fixed inset-0 bg-black/65 dark:bg-app-bg/85 backdrop-blur-xs flex items-center justify-center p-4 z-50 no-print"
          >
            <div
              className={`bg-app-surface border-2 rounded-xl w-full max-w-md shadow-2xl overflow-hidden text-app-text ${
                isRedAlert ? 'border-red-500/70' : 'border-amber-500/70'
              }`}
            >
              <div
                className={`p-5 border-b flex items-start gap-3.5 ${
                  isRedAlert
                    ? 'bg-red-500/15 border-red-500/30'
                    : 'bg-amber-500/15 border-amber-500/30'
                }`}
              >
                <div
                  className={`p-2.5 rounded-lg shrink-0 border ${
                    isRedAlert
                      ? 'bg-red-500/20 text-red-600 dark:text-red-400 border-red-500/30'
                      : 'bg-amber-500/20 text-amber-600 dark:text-amber-400 border-amber-500/30'
                  }`}
                >
                  {isRedAlert ? <ShieldAlert size={22} /> : <AlertTriangle size={22} />}
                </div>
                <div className="min-w-0 flex-1">
                  <p
                    className={`text-[10px] font-bold uppercase tracking-widest ${
                      isRedAlert
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {subtitle}
                  </p>
                  <h4
                    id="license-alert-modal-title"
                    className="text-sm font-extrabold text-app-text mt-0.5 leading-snug"
                  >
                    {title}
                  </h4>
                </div>
              </div>

              <div className="p-5 space-y-4 text-xs leading-relaxed">
                {stage === 'upcoming_7d' && (
                  <p className="text-app-text/90 font-medium">
                    {licenseDaysRemaining === 0 ? (
                      <>
                        Tu licencia de uso vence <strong>hoy ({validDateText})</strong>.
                      </>
                    ) : (
                      <>
                        Falta{licenseDaysRemaining === 1 ? '' : 'n'}{' '}
                        <strong>
                          {licenseDaysRemaining} día{licenseDaysRemaining === 1 ? '' : 's'}
                        </strong>{' '}
                        para que venza la licencia (vencimiento: <strong>{validDateText}</strong>).
                      </>
                    )}{' '}
                    Si no se renueva a tiempo, al vencer no podrás realizar cambios en el sistema (solo consulta e
                    impresión).
                  </p>
                )}

                {stage === 'grace' && (
                  <p className="text-app-text/90 font-medium">
                    La licencia venció el <strong>{validDateText}</strong>. Te encuentras dentro de los{' '}
                    <strong>{licenseGraceDays}</strong> días de gracia (quedan{' '}
                    <strong>
                      {graceRem} día{graceRem === 1 ? '' : 's'}
                    </strong>
                    ). Si no se renueva antes de finalizar el período de gracia,{' '}
                    <strong>no podrás realizar cambios</strong> y el sistema pasará a solo lectura.
                  </p>
                )}

                {stage === 'overdue_info' && (
                  <p className="text-app-text/90 font-medium">
                    La fecha de vigencia de la licencia ya venció el <strong>{validDateText}</strong>. Al aplicarse el
                    control de expiración <strong>no podrás realizar cambios</strong> en el sistema.
                  </p>
                )}

                {stage === 'readonly' && (
                  <p className="text-app-text/90 font-medium">
                    {isLicenseOwner
                      ? `La licencia venció (${validDateText}) y terminó el período de gracia. Los usuarios de la empresa están bloqueados en modo solo lectura; tu cuenta propietaria puede extender la vigencia ahora.`
                      : `La licencia venció (${validDateText}) y superó el período de gracia. Ya no podrás realizar cambios (crear, editar, anular ni eliminar); solo puedes consultar, imprimir y exportar.`}
                  </p>
                )}

                <div
                  className={`rounded-lg p-3 border flex items-start gap-2.5 ${
                    isRedAlert
                      ? 'bg-red-500/10 border-red-500/40 text-red-900 dark:text-red-200'
                      : 'bg-amber-500/10 border-amber-500/40 text-amber-900 dark:text-amber-200'
                  }`}
                >
                  <Mail size={16} className="shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <span className="block text-[10px] font-bold uppercase tracking-wider opacity-80">
                      Comunícate con el correo para renovar:
                    </span>
                    <span className="font-mono font-bold text-xs break-all select-all">
                      {resolvedLicenseContact}
                    </span>
                  </div>
                </div>
              </div>

              <div className="bg-app-bg/60 px-5 py-3.5 border-t border-app-border flex items-center justify-end gap-2.5">
                {isLicenseOwner && (
                  <button
                    type="button"
                    onClick={() => {
                      dismissModal();
                      handleTabChange('license');
                    }}
                    className="px-4 py-2 rounded-lg bg-app-primary hover:bg-app-primary/90 text-white text-xs font-bold transition cursor-pointer"
                  >
                    Ir a Licencia
                  </button>
                )}
                <button
                  type="button"
                  onClick={dismissModal}
                  className={`px-4 py-2 rounded-lg text-white text-xs font-bold transition cursor-pointer ${
                    isRedAlert
                      ? 'bg-red-600 hover:bg-red-700'
                      : 'bg-amber-600 hover:bg-amber-700'
                  }`}
                >
                  Entendido
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
