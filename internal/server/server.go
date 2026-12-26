// Package server wires the HTTP API, the two WebSocket channels (PTY and
// chat) and the static web client together.
package server

import (
	"agentbox/internal/syncproto"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"agentbox/internal/announce"
	"agentbox/internal/config"
	"agentbox/internal/credentials"
	"agentbox/internal/decision"
	"agentbox/internal/dockerx"
	"agentbox/internal/extension"
	"agentbox/internal/filesearch"
	"agentbox/internal/gitaccess"
	"agentbox/internal/gitx"
	"agentbox/internal/iconset"
	"agentbox/internal/imageupdate"
	"agentbox/internal/mcpconfig"
	"agentbox/internal/pricecatalog"
	"agentbox/internal/storagepolicy"
	"agentbox/internal/store"
	"agentbox/internal/theme"
	"agentbox/internal/toolstore"
	"agentbox/internal/usage"
	"agentbox/internal/web"
	"agentbox/internal/workspace"
)

// legacyUser is the single-user era placeholder; seedUsers migrates its
// sessions and data directory to the admin account on first multi-user boot.
const legacyUser = "default"

// migrateLegacyUserDir renames data/users/default to data/users/<admin> once.
// Docker bind mounts of already-running containers keep working across the
// rename; restarted containers pick up the new path from sessionDir.
func migrateLegacyUserDir(dataDir string) {
	oldDir := filepath.Join(dataDir, "users", legacyUser)
	newDir := filepath.Join(dataDir, "users", adminUser)
	if _, err := os.Stat(oldDir); err != nil {
		return
	}
	if _, err := os.Stat(newDir); !os.IsNotExist(err) {
		return
	}
	if err := os.Rename(oldDir, newDir); err != nil {
		log.Printf("migrate legacy user dir: %v", err)
	}
}

type Server struct {
	// turnLimit, when set, replaces the configured turn time limit; tests
	// use it for limits shorter than the setting's minutes allow.
	turnLimit          time.Duration
	decisionService    decision.Service
	decisionProvider   func(config.DecisionJev) decision.Provider
	delegations        delegationRegistry
	clientIdentityOnce sync.Once
	clientInstanceID   string
	clientIdentityErr  error

	clientLeasesOnce    sync.Once
	clientLeases        *syncproto.Leases
	clientManifestOnce  sync.Once
	clientManifestSlots chan struct{}
	clientInventoryMu   sync.Mutex
	clientInventories   map[string]*clientJournalInventory

	clientPairsOnce sync.Once
	clientPairs     *pairStore

	imageUpdatesOnce sync.Once
	imageUpdates     *imageupdate.Service

	mcpOnce       sync.Once
	mcp           *mcpconfig.Service
	themesOnce    sync.Once
	themes        *theme.Service
	iconsOnce     sync.Once
	icons         *iconset.Service
	threadIndexes threadIndexCache
	announceOnce  sync.Once
	announce      *announce.Service
	mcpCheckMu    sync.Mutex
	mcpChecks     map[string]bool
	gitOperations gitOperationRegistry
	gitTerminal   gitTerminalRegistry
	gitOAuth      gitOAuthState

	gitVaultOnce  sync.Once
	gitSecrets    *gitaccess.Vault
	gitHTTPClient func(context.Context, store.GitConnection) (*http.Client, func(), error)

	priceCatalogOnce sync.Once
	prices           *pricecatalog.Service

	network          networkState
	egress           egressState
	updates          updateState
	storage          storageState
	storageReserveMu sync.Mutex
	storageReserved  int64
	storageUsersMu   sync.Mutex
	storageUsers     map[string]bool
	cliCatalog       cliCatalogCache  // models the Agent image's CLIs list, per image ID
	fileSearch       filesearch.Cache // workspace file names for the composer's "@" mentions
	runtimeOnce      sync.Once
	serving          atomic.Bool
	life             *runtimeState
	cfg              *config.Config
	store            *store.Store
	dock             *dockerx.Manager
	git              *gitx.Runner
	chat             *chatManager
	attachmentMu     sync.Mutex // receipt acceptance and attachment TTL deletion
	tunnels          *tunnelHub
	pairs            *pairStore    // outstanding abox-link pairing codes
	previews         *previewStore // 短时只读的 HTML 预览通行证
	mapAuth          mapSourceAuth // source-IP cache for tunnel port-map listeners

	tunnelMu   sync.Mutex   // guards the SOCKS listener lifecycle below
	tunnelLn   net.Listener // nil when the tunnel proxy is not running
	tunnelBind string       // bind address tunnelLn was created with

	bridgeMu   sync.Mutex   // guards the account-proxy bridge lifecycle below
	bridgeLn   net.Listener // nil when the bridge is not running
	bridgeBind string       // bind address bridgeLn was created with
	bridgeUp   atomic.Bool  // set while the bridge is actually bound

	extensions *extension.Host     // extension host; see extensions.go
	modelGW    modelGatewayState   // model gateway behind the model.* hooks; see modelgateway.go
	usageTel   usageTelemetryState // per-request timing from the CLIs; see usage_telemetry.go
	keepalive  keepaliveState      // prompt caches kept warm while users are away; see keepalive.go
	quota      quotaWindows        // subscriptions' five-hour windows; see quota_pause.go
	acctUsage  acctUsageCache      // subscription windows for the account usage view; see acctusage_cache.go
	quotaStops quotaTerminalStops  // terminal agents stopped once the balance runs out; see quota_terminal.go

	codexPairs    codexPairing  // Codex requests waiting for their completion record
	codexRollouts codexRollouts // Codex conversations known to keep a rollout

	upgrader websocket.Upgrader

	startedAt  time.Time
	bootListen string // 启动时的监听地址；与配置不一致说明改动需重启

	credentialsOnce sync.Once
	credentials     *credentials.Service
	creationWork    creationWork
	workspaceOnce   sync.Once
	workspace       *workspace.Service

	marketMu sync.Mutex // 串行化官方市场的 git 抓取（拉仓库、装技能）

	logins   *loginGuard  // per-IP failed-login throttle
	activity activityGate // per-user write throttle for activity reports

	mon *monState // 上一帧计数器快照，供监控页按轮询间隔算 CPU 速率

	usageOnce sync.Once
	usage     *usage.Service
	usageLive *usageLiveHub
	records   *termRecords // 终端页「记录」视图
}

func New(cfg *config.Config) (*Server, error) { return NewContext(context.Background(), cfg) }

func NewContext(ctx context.Context, cfg *config.Config) (*Server, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := storagepolicy.CheckMount(ctx, cfg.GetStoragePolicy()); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(cfg.DataDir, 0o755); err != nil {
		return nil, err
	}
	// Created empty so operators can discover it; an empty template is a no-op.
	if err := os.MkdirAll(filepath.Join(cfg.DataDir, "home-template"), 0o755); err != nil {
		return nil, err
	}
	st, err := store.Open(filepath.Join(cfg.DataDir, "state.db"))
	if err != nil {
		return nil, err
	}
	if err := st.InitDefaultModels(cfg.GetDefaultModels()); err != nil {
		st.Close()
		return nil, err
	}
	if err := st.RecoverWorkspaceImports(); err != nil {
		st.Close()
		return nil, err
	}
	if err := st.RecoverGitOperations(); err != nil {
		st.Close()
		return nil, err
	}
	if err := st.RecoverChatRequests(); err != nil {
		st.Close()
		return nil, err
	}
	if err := st.RecoverDelegations(); err != nil {
		st.Close()
		return nil, err
	}
	dock, err := dockerx.NewContext(ctx, cfg)
	if err != nil {
		st.Close()
		return nil, err
	}
	s := &Server{
		cfg:        cfg,
		store:      st,
		dock:       dock,
		tunnels:    newTunnelHub(),
		pairs:      newPairStore(),
		previews:   newPreviewStore(),
		startedAt:  time.Now(),
		bootListen: cfg.GetListen(),
		logins:     newLoginGuard(),
		mon:        newMonState(),
		usageLive:  newUsageLiveHub(),
		upgrader: websocket.Upgrader{
			ReadBufferSize:  32 << 10,
			WriteBufferSize: 32 << 10,
			CheckOrigin:     sameHostOrigin,
		},
	}

	s.records = s.newTermRecords()
	dock.SetToolCacheIdentity(func(name string) (string, error) {
		user, ok := st.GetUser(name)
		if !ok || user.CreatedAt.IsZero() {
			return "", errors.New("cache owner no longer exists")
		}
		instance, err := s.clientIdentity()
		if err != nil {
			return "", err
		}
		return toolstore.OwnerKey(instance, user.Name, user.CreatedAt.UTC().Format(time.RFC3339Nano)), nil
	})
	st.OnUsageWritten(func(writes []store.UsageWrite) {
		s.usageLive.publish(writes)
		s.noteUsageForQuota(writes)
	})
	s.chat = newChatManager(s)
	s.git = gitx.New(dock, s.prepareGitSession)
	if err := s.initExtensions(); err != nil {
		dock.Close()
		st.Close()
		return nil, err
	}
	if err := s.seedUsers(); err != nil {
		dock.Close()
		st.Close()
		return nil, err
	}
	for _, sess := range st.All() {
		if err := dock.CheckStorageQuotaContainer(ctx, sess.ContainerID); err != nil {
			dock.Close()
			st.Close()
			return nil, err
		}
	}
	for _, user := range st.ListUsers() {
		if err := s.ensureUserStorage(ctx, user); err != nil {
			dock.Close()
			st.Close()
			return nil, err
		}
	}
	s.reconcile(ctx)
	if err := ctx.Err(); err != nil {
		dock.Close()
		st.Close()
		return nil, err
	}
	return s, nil
}

// reconcile fixes session status after a server restart: a session is running
// iff its container is actually running.
func (s *Server) reconcile(parent context.Context) {
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()
	for _, sess := range s.store.All() {
		running := s.dock.IsRunning(ctx, sess.ContainerID)
		if ctx.Err() != nil {
			return
		}
		status := store.StatusStopped
		if running {
			status = store.StatusRunning
			// Give a container that survived the restart a fresh idle window
			// instead of letting the first sweep stop it out from under a user.
			s.workspaces().Activity().Touch(sess.ID)
		}
		if sess.Status != status {
			if _, err := s.store.Update(sess.ID, func(x *store.Session) {
				x.Status = status
				if status == store.StatusRunning {
					x.StopReason = ""
				}
			}); err != nil {
				log.Printf("reconcile %s: %v", sess.ID, err)
			}
		}
	}
}

func sameHostOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	// Accept both http and https origins pointing at the same host.
	trimmed := strings.TrimPrefix(strings.TrimPrefix(origin, "https://"), "http://")
	return strings.EqualFold(trimmed, r.Host)
}

func (s *Server) Handler() http.Handler {
	return operationHandler(s.admit(s.routes()))
}

func (s *Server) routes() *http.ServeMux {
	mux := http.NewServeMux()

	mux.HandleFunc("POST /api/login", s.handleLogin)
	mux.Handle("POST /api/tunnel/probe", s.auth(http.HandlerFunc(s.handleNetworkProbe)))
	mux.HandleFunc("GET /api/ping", s.handlePing)
	// 全站图标配置不含敏感信息，登录页也要用，所以读取不需要登录
	mux.HandleFunc("GET /api/icons", s.handleIcons)
	mux.Handle("PUT /api/icons", s.admin(http.HandlerFunc(s.handleIconsPut)))
	mux.Handle("GET /api/announcement", s.auth(http.HandlerFunc(s.handleAnnouncement)))
	mux.Handle("PUT /api/announcement", s.admin(http.HandlerFunc(s.handleAnnouncementPut)))
	mux.Handle("DELETE /api/announcement", s.admin(http.HandlerFunc(s.handleAnnouncementDelete)))
	mux.Handle("GET /api/announcement/activity", s.admin(http.HandlerFunc(s.handleAnnouncementActivity)))
	mux.Handle("POST /api/logout", s.auth(http.HandlerFunc(s.handleLogout)))
	mux.Handle("GET /api/clients/capabilities", s.auth(http.HandlerFunc(s.handleClientCapabilities)))
	mux.Handle("POST /api/clients/pair", s.auth(http.HandlerFunc(s.handleClientPair)))
	mux.HandleFunc("POST /api/clients/pair/redeem", s.handleClientPairRedeem)
	mux.Handle("GET /api/sessions/{id}/client-projects", s.auth(s.withSession(s.handleClientProjects)))
	mux.Handle("GET /api/sessions/{id}/sync/manifest", s.auth(s.withSession(s.withSyncIdentity(s.handleClientManifest))))
	mux.Handle("GET /api/sessions/{id}/sync/file", s.auth(s.withSession(s.withSyncIdentity(s.handleClientFile))))
	mux.Handle("GET /api/sessions/{id}/sync/storage", s.auth(s.withSession(s.withSyncIdentity(s.handleClientStorage))))
	mux.Handle("GET /api/sessions/{id}/sync/recovery-operations", s.auth(s.withSession(s.withSyncIdentity(s.handleClientRecoveryOperations))))
	mux.Handle("GET /api/sessions/{id}/sync/recovery-operations/{operation}", s.auth(s.withSession(s.withSyncIdentity(s.handleClientRecoveryInspect))))
	mux.Handle("POST /api/sessions/{id}/sync/recovery-operations/{operation}/retire", s.auth(s.withSession(s.withSyncIdentity(s.handleClientRecoveryInspectRetire))))
	mux.Handle("POST /api/sessions/{id}/sync/operations/{operation}/retire", s.auth(s.withSession(s.withSyncIdentity(s.handleClientRetire))))
	mux.Handle("GET /api/sessions/{id}/sync/operations/{operation}", s.auth(s.withSession(s.withSyncIdentity(s.handleClientOperation))))
	mux.Handle("GET /api/sessions/{id}/sync/operations/{operation}/{recovery}", s.auth(s.withSession(s.withSyncIdentity(s.handleClientOperation))))
	mux.Handle("POST /api/sessions/{id}/sync/apply", s.auth(s.withSession(s.withSyncIdentity(s.handleClientMutation))))
	mux.Handle("POST /api/sessions/{id}/sync/lease", s.auth(s.withSession(s.withSyncIdentity(s.handleClientLease))))
	mux.Handle("POST /api/sessions/{id}/client-projects", s.auth(s.withSession(s.handleClientProjects)))
	mux.Handle("PUT /api/sessions/{id}/client-projects/{project}", s.auth(s.withSession(s.handleClientProjects)))
	mux.Handle("DELETE /api/sessions/{id}/client-projects/{project}", s.auth(s.withSession(s.handleClientProjectDelete)))
	mux.Handle("GET /api/sessions/{id}/client-terminals", s.auth(s.withSession(s.handleClientTerminals)))
	mux.Handle("POST /api/sessions/{id}/client-terminals", s.auth(s.withSession(s.handleClientTerminals)))
	mux.Handle("DELETE /api/sessions/{id}/client-terminals/{terminal}", s.auth(s.withSession(s.handleClientTerminalDelete)))
	mux.Handle("GET /api/sessions/{id}/client-terminals/{terminal}/stream", s.auth(s.withSession(s.handleClientTerminalWS)))
	mux.Handle("GET /api/me", s.auth(http.HandlerFunc(s.handleMe)))
	mux.Handle("GET /api/sessions/{id}/delegation/options", s.auth(s.withSession(s.handleDelegationOptions)))
	mux.Handle("GET /api/sessions/{id}/delegations/{delegation}", s.auth(s.withSession(s.handleDelegationGet)))
	mux.Handle("GET /api/sessions/{id}/delegations/{delegation}/log", s.auth(s.withSession(s.handleDelegationLog)))
	mux.Handle("GET /api/delegation/stats", s.admin(http.HandlerFunc(s.handleDelegationStats)))
	mux.Handle("GET /api/onboarding", s.auth(http.HandlerFunc(s.handleOnboarding)))
	mux.Handle("GET /api/session-creations", s.auth(http.HandlerFunc(s.handleCreationList)))
	mux.Handle("PUT /api/session-creations/{request}", s.auth(http.HandlerFunc(s.handleCreateSession)))
	mux.Handle("GET /api/session-creations/{request}", s.auth(http.HandlerFunc(s.handleCreationGet)))
	mux.Handle("POST /api/session-creations/{request}", s.auth(http.HandlerFunc(s.handleCreationAction)))
	mux.Handle("POST /api/session-creations/{request}/upload", s.auth(http.HandlerFunc(s.handleProjectUpload)))
	mux.Handle("POST /api/session-creations/{request}/git", s.auth(http.HandlerFunc(s.handleProjectGit)))
	mux.Handle("POST /api/me/password", s.auth(http.HandlerFunc(s.handleChangePassword)))
	mux.Handle("POST /api/me/activity", s.auth(http.HandlerFunc(s.handleActivityReport)))
	mux.Handle("GET /api/me/git", s.auth(http.HandlerFunc(s.handleGitProfile)))
	mux.Handle("GET /api/git/connections", s.auth(http.HandlerFunc(s.handleGitConnections)))
	mux.Handle("GET /api/git/connections/{connection}/shares", s.admin(http.HandlerFunc(s.handleGitShares)))
	mux.Handle("PUT /api/git/connections/{connection}/shares", s.admin(http.HandlerFunc(s.handleGitShares)))
	mux.Handle("GET /api/git/oauth/apps", s.auth(http.HandlerFunc(s.handleGitOAuthApps)))
	mux.Handle("PUT /api/git/oauth/apps", s.admin(http.HandlerFunc(s.handleGitOAuthApps)))
	mux.Handle("POST /api/git/oauth/start", s.auth(http.HandlerFunc(s.handleGitOAuthStart)))
	mux.Handle("POST /api/git/connections/{connection}/revoke", s.auth(s.gitOperation("oauth.revoke", http.HandlerFunc(s.handleGitOAuthRevoke))))
	mux.HandleFunc("GET /api/git/oauth/callback", s.handleGitOAuthCallback)
	mux.Handle("GET /api/git/operations", s.auth(http.HandlerFunc(s.handleGitOperations)))
	mux.Handle("GET /api/git/operations/{operation}", s.auth(http.HandlerFunc(s.handleGitOperation)))
	mux.Handle("POST /api/git/operations/{operation}/cancel", s.auth(http.HandlerFunc(s.handleGitOperationCancel)))
	mux.Handle("POST /api/git/connections", s.auth(http.HandlerFunc(s.handleGitConnections)))
	mux.Handle("PATCH /api/git/connections/{connection}", s.auth(http.HandlerFunc(s.handleGitConnection)))
	mux.Handle("POST /api/git/connections/{connection}/test", s.auth(s.gitOperation("connection.test", http.HandlerFunc(s.handleGitConnectionTest))))
	mux.Handle("DELETE /api/git/connections/{connection}", s.auth(http.HandlerFunc(s.handleGitConnection)))
	mux.Handle("GET /api/me/git/default", s.auth(http.HandlerFunc(s.handleGitDefault)))
	mux.Handle("PUT /api/me/git/default", s.auth(http.HandlerFunc(s.handleGitDefault)))
	mux.Handle("GET /api/sessions/{id}/git/default", s.auth(s.withSession(s.handleSessionGitDefault)))
	mux.Handle("PUT /api/sessions/{id}/git/default", s.auth(s.withSession(s.handleSessionGitDefault)))
	mux.Handle("GET /api/sessions/{id}/git/bindings", s.auth(s.withSession(s.handleGitBindings)))
	mux.Handle("PUT /api/sessions/{id}/git/bindings", s.auth(s.withSession(s.handleGitBindings)))
	mux.Handle("PUT /api/me/git", s.auth(http.HandlerFunc(s.handleGitProfile)))
	mux.Handle("GET /api/users", s.admin(http.HandlerFunc(s.handleUserList)))
	mux.Handle("GET /api/user-activity", s.admin(http.HandlerFunc(s.handleUserActivity)))
	mux.Handle("GET /api/login-events", s.admin(http.HandlerFunc(s.handleLoginEvents)))
	mux.Handle("POST /api/users", s.admin(http.HandlerFunc(s.handleUserCreate)))
	mux.Handle("DELETE /api/users/{name}", s.admin(http.HandlerFunc(s.handleUserDelete)))
	mux.Handle("POST /api/users/{name}/password", s.admin(http.HandlerFunc(s.handleUserSetPassword)))
	mux.Handle("PUT /api/users/{name}/storage", s.admin(http.HandlerFunc(s.handleUserStoragePut)))
	mux.Handle("GET /api/users/{name}/quota", s.admin(http.HandlerFunc(s.handleQuotaGet)))
	mux.Handle("PUT /api/users/{name}/quota", s.admin(http.HandlerFunc(s.handleQuotaSet)))
	mux.Handle("POST /api/users/{name}/credits", s.admin(http.HandlerFunc(s.handleCreditGrant)))
	mux.Handle("GET /api/usage", s.auth(http.HandlerFunc(s.handleUsageReport)))
	mux.Handle("GET /api/usage/events", s.auth(http.HandlerFunc(s.handleUsageEvents)))
	mux.Handle("GET /api/usage/trend", s.auth(http.HandlerFunc(s.handleUsageTrend)))
	mux.Handle("GET /api/usage/live", s.auth(http.HandlerFunc(s.handleUsageLive)))
	mux.Handle("GET /api/accounts", s.auth(http.HandlerFunc(s.handleAccounts)))
	mux.Handle("POST /api/accounts", s.admin(http.HandlerFunc(s.handleAccountCreate)))
	mux.Handle("PATCH /api/accounts/{id}", s.admin(http.HandlerFunc(s.handleAccountPatch)))
	mux.Handle("DELETE /api/accounts/{id}", s.admin(http.HandlerFunc(s.handleAccountDelete)))
	mux.Handle("POST /api/accounts/{id}/oauth/start", s.admin(http.HandlerFunc(s.handleOAuthStart)))
	mux.Handle("POST /api/accounts/{id}/oauth/finish", s.admin(http.HandlerFunc(s.handleOAuthFinish)))
	mux.Handle("POST /api/accounts/{id}/apikey", s.admin(http.HandlerFunc(s.handleSetAPIKey)))
	mux.Handle("DELETE /api/accounts/{id}/apikey", s.admin(http.HandlerFunc(s.handleClearAPIKey)))
	mux.Handle("POST /api/accounts/{id}/apikey/test", s.admin(http.HandlerFunc(s.handleAPIKeyTest)))
	mux.Handle("POST /api/accounts/{id}/models/discover", s.admin(http.HandlerFunc(s.handleAccountModelsDiscover)))
	mux.Handle("GET /api/proxies", s.admin(http.HandlerFunc(s.handleProxyList)))
	mux.Handle("POST /api/proxies", s.admin(http.HandlerFunc(s.handleProxyCreate)))
	mux.Handle("POST /api/proxies/test", s.admin(http.HandlerFunc(s.handleProxyTest)))
	mux.Handle("POST /api/proxies/import", s.admin(http.HandlerFunc(s.handleProxyImport)))
	mux.Handle("GET /api/proxies/export", s.admin(http.HandlerFunc(s.handleProxyExport)))
	mux.Handle("PATCH /api/proxies/{id}", s.admin(http.HandlerFunc(s.handleProxyPatch)))
	mux.Handle("DELETE /api/proxies/{id}", s.admin(http.HandlerFunc(s.handleProxyDelete)))
	mux.Handle("GET /api/pricing", s.admin(http.HandlerFunc(s.handlePricing)))
	mux.Handle("PUT /api/pricing", s.admin(http.HandlerFunc(s.handlePricingSave)))
	mux.Handle("POST /api/pricing/check", s.admin(http.HandlerFunc(s.handlePricingCheck)))
	mux.Handle("POST /api/pricing/apply", s.admin(http.HandlerFunc(s.handlePricingApply)))
	mux.Handle("POST /api/pricing/restore", s.admin(http.HandlerFunc(s.handlePricingRestore)))
	mux.Handle("GET /api/image-updates", s.admin(http.HandlerFunc(s.handleImageUpdates)))
	mux.Handle("POST /api/image-updates/{action}", s.admin(http.HandlerFunc(s.handleImageUpdateAction)))
	mux.Handle("GET /api/settings", s.admin(http.HandlerFunc(s.handleGetSettings)))
	mux.Handle("GET /api/extensions", s.admin(http.HandlerFunc(s.handleExtensions)))
	mux.Handle("GET /api/extensions/{id}", s.admin(http.HandlerFunc(s.handleExtension)))
	mux.Handle("PUT /api/extensions/{id}", s.admin(http.HandlerFunc(s.handleUpdateExtension)))
	mux.Handle("GET /api/extensions/{id}/logs", s.admin(http.HandlerFunc(s.handleExtensionLogs)))
	mux.Handle("GET /api/extensions/{id}/events", s.admin(http.HandlerFunc(s.handleExtensionEvents)))
	mux.Handle("PUT /api/settings", s.admin(http.HandlerFunc(s.handlePutSettings)))
	mux.Handle("GET /api/storage", s.admin(http.HandlerFunc(s.handleStorage)))
	mux.Handle("GET /api/storage/quotas", s.admin(http.HandlerFunc(s.handleStorageQuotas)))
	mux.Handle("DELETE /api/cache/marketplace", s.admin(http.HandlerFunc(s.handleClearMarketCache)))
	mux.Handle("GET /api/diagnostics", s.admin(http.HandlerFunc(s.handleDiagnostics)))
	mux.Handle("POST /api/diagnostics", s.admin(http.HandlerFunc(s.handleCheckDiagnostics)))
	mux.Handle("GET /api/diagnostics/ws", s.admin(http.HandlerFunc(s.handleDiagnosticWS)))
	mux.Handle("POST /api/sessions/{id}/diagnostics", s.auth(s.withSession(s.handleSessionDiagnostics)))
	mux.Handle("GET /api/sessions/{id}/diagnostics/ws", s.auth(s.withSession(func(w http.ResponseWriter, r *http.Request, _ store.Session) { s.handleDiagnosticWS(w, r) })))
	mux.Handle("GET /api/system", s.admin(http.HandlerFunc(s.handleSystem)))
	mux.Handle("GET /api/updates", s.admin(http.HandlerFunc(s.handleUpdates)))
	mux.Handle("GET /api/updates/components", s.admin(http.HandlerFunc(s.handleUpdateComponents)))
	mux.Handle("POST /api/updates/check", s.admin(http.HandlerFunc(s.handleUpdateCheck)))
	mux.Handle("GET /api/updates/upgrade", s.admin(http.HandlerFunc(s.handleUpgradeStatus)))
	mux.Handle("POST /api/updates/upgrade", s.admin(http.HandlerFunc(s.handleUpgradeStart)))
	mux.Handle("GET /api/monitor", s.admin(http.HandlerFunc(s.handleMonitor)))
	mux.Handle("GET /api/sessions", s.auth(http.HandlerFunc(s.handleListSessions)))
	mux.Handle("POST /api/sessions", s.auth(http.HandlerFunc(s.handleCreateSession)))
	mux.Handle("GET /api/sessions/{id}", s.auth(s.withSession(s.handleGetSession)))
	mux.Handle("POST /api/sessions/{id}/start", s.auth(s.withSession(s.handleStartSession)))
	mux.Handle("POST /api/sessions/{id}/stop", s.auth(s.withSession(s.handleStopSession)))
	mux.Handle("PATCH /api/sessions/{id}", s.auth(s.withSession(s.handleRenameSession)))
	mux.Handle("PUT /api/sessions/{id}/account", s.auth(s.withSession(s.handleSwitchAccount)))
	mux.Handle("DELETE /api/sessions/{id}", s.auth(s.withSession(s.handleDeleteSession)))
	mux.Handle("GET /api/sessions/{id}/models", s.auth(s.withSession(s.handleSessionModels)))
	mux.Handle("GET /api/sessions/{id}/commands", s.auth(s.withSession(s.handleSlashCommands)))
	mux.Handle("GET /api/sessions/{id}/account/usage", s.auth(s.withSession(s.handleAccountUsage)))
	mux.Handle("GET /api/sessions/{id}/keepalive", s.auth(s.withSession(s.handleGetKeepalive)))
	mux.Handle("PUT /api/sessions/{id}/keepalive", s.auth(s.withSession(s.handlePutKeepalive)))
	mux.Handle("POST /api/sessions/{id}/keepalive/stop", s.auth(s.withSession(s.handleStopKeepalive)))
	mux.Handle("POST /api/sessions/{id}/upload", s.auth(s.withSession(s.handleUpload)))
	mux.Handle("GET /api/sessions/{id}/archive", s.auth(s.withSession(s.handleArchive)))
	mux.Handle("GET /api/sessions/{id}/files", s.auth(s.withSession(s.handleFiles)))
	mux.Handle("GET /api/sessions/{id}/files/search", s.auth(s.withSession(s.handleFileMentions)))
	mux.Handle("GET /api/sessions/{id}/chat/tasks", s.auth(s.withSession(s.handleChatTasks)))
	mux.Handle("DELETE /api/sessions/{id}/files", s.auth(s.withSession(s.handleFileDelete)))
	mux.Handle("POST /api/sessions/{id}/files/move", s.auth(s.withSession(s.handleFileMove)))
	mux.Handle("POST /api/sessions/{id}/files/copy", s.auth(s.withSession(s.handleFileCopy)))
	mux.Handle("POST /api/sessions/{id}/files/mkdir", s.auth(s.withSession(s.handleFileMkdir)))
	mux.Handle("POST /api/sessions/{id}/files/create", s.auth(s.withSession(s.handleFileCreate)))
	mux.Handle("POST /api/sessions/{id}/files/rename", s.auth(s.withSession(s.handleFileRename)))
	mux.Handle("GET /api/sessions/{id}/file", s.auth(s.withSession(s.handleFileGet)))
	mux.Handle("PUT /api/sessions/{id}/file", s.auth(s.withSession(s.handleFilePut)))
	mux.Handle("GET /api/sessions/{id}/preview", s.auth(s.withSession(s.handlePreviewGrant)))
	mux.Handle("POST /api/sessions/{id}/images", s.auth(s.withSession(s.handleImageUpload)))
	mux.Handle("POST /api/sessions/{id}/attachments/validate", s.auth(s.withSession(s.handleAttachmentValidate)))
	mux.Handle("POST /api/mcp/import", s.auth(http.HandlerFunc(s.handleMCPUserImport)))
	mux.Handle("POST /api/sessions/{id}/mcp/import", s.auth(s.withSession(s.handleMCPSessionImport)))
	mux.Handle("POST /api/sessions/{id}/mcp/{name}/copy", s.auth(s.withSession(s.handleMCPCopy)))
	mux.Handle("GET /api/mcp", s.auth(http.HandlerFunc(s.handleMCPUser)))
	mux.Handle("GET /api/themes", s.auth(http.HandlerFunc(s.handleThemes)))
	mux.Handle("POST /api/themes/validate", s.auth(http.HandlerFunc(s.handleThemeValidate)))
	mux.Handle("PUT /api/themes/site/{id}", s.admin(http.HandlerFunc(s.handleSiteThemePut)))
	mux.Handle("DELETE /api/themes/site/{id}", s.admin(http.HandlerFunc(s.handleSiteThemeDelete)))
	mux.Handle("PUT /api/themes/user/{id}", s.auth(http.HandlerFunc(s.handleUserThemePut)))
	mux.Handle("DELETE /api/themes/user/{id}", s.auth(http.HandlerFunc(s.handleUserThemeDelete)))
	mux.Handle("PUT /api/mcp/{name}", s.auth(http.HandlerFunc(s.handleMCPUser)))
	mux.Handle("DELETE /api/mcp/{name}", s.auth(http.HandlerFunc(s.handleMCPUser)))
	mux.Handle("GET /api/sessions/{id}/mcp", s.auth(s.withSession(s.handleMCPSession)))
	mux.Handle("PUT /api/sessions/{id}/mcp/{name}", s.auth(s.withSession(s.handleMCPSession)))
	mux.Handle("DELETE /api/sessions/{id}/mcp/{name}", s.auth(s.withSession(s.handleMCPSession)))
	mux.Handle("POST /api/sessions/{id}/mcp/{name}/adopt", s.auth(s.withSession(s.handleMCPAdopt)))
	mux.Handle("POST /api/sessions/{id}/mcp/{name}/check", s.auth(s.withSession(s.handleMCPCheck)))
	mux.Handle("GET /api/marketplace", s.auth(http.HandlerFunc(s.handleMarketList)))
	mux.Handle("POST /api/sessions/{id}/skills/market", s.auth(s.withSession(s.handleSkillMarketInstall)))
	mux.Handle("GET /api/sessions/{id}/skills", s.auth(s.withSession(s.handleSkillList)))
	mux.Handle("POST /api/sessions/{id}/skills", s.auth(s.withSession(s.handleSkillInstall)))
	mux.Handle("GET /api/sessions/{id}/skills/{name}", s.auth(s.withSession(s.handleSkillGet)))
	mux.Handle("GET /api/sessions/{id}/skills/{name}/file", s.auth(s.withSession(s.handleSkillFile)))
	mux.Handle("DELETE /api/sessions/{id}/skills/{name}", s.auth(s.withSession(s.handleSkillDelete)))
	mux.Handle("POST /api/sessions/{id}/skills/{name}/copy", s.auth(s.withSession(s.handleSkillCopy)))
	mux.Handle("GET /api/sessions/{id}/git/status", s.auth(s.withSession(s.handleGitStatus)))
	mux.Handle("GET /api/sessions/{id}/git/branches", s.auth(s.withSession(s.handleGitBranches)))
	mux.Handle("POST /api/sessions/{id}/git/remotes", s.auth(s.gitOperation("remote.edit", s.withSession(s.handleGitRemoteEdit))))
	mux.Handle("GET /api/sessions/{id}/git/reviews", s.auth(s.gitOperation("review.list", s.withSession(s.handleGitReviews))))
	mux.Handle("POST /api/sessions/{id}/git/review-preview", s.auth(s.gitOperation("review.preview", s.withSession(s.handleGitReviewPreview))))
	mux.Handle("POST /api/sessions/{id}/git/reviews", s.auth(s.gitOperation("review.create", s.withSession(s.handleGitReviewCreate))))
	mux.Handle("POST /api/sessions/{id}/git/branches", s.auth(s.gitOperation("branch", s.withSession(s.handleGitBranchAction))))
	mux.Handle("GET /api/sessions/{id}/git/diff", s.auth(s.withSession(s.handleGitDiff)))
	mux.Handle("GET /api/sessions/{id}/git/file", s.auth(s.withSession(s.handleGitFile)))
	mux.Handle("POST /api/sessions/{id}/git/commit", s.auth(s.gitOperation("commit", s.withSession(s.handleGitCommit))))
	mux.Handle("GET /api/sessions/{id}/git/terminal", s.auth(s.withSession(s.handleGitTerminal)))
	mux.Handle("POST /api/sessions/{id}/git/terminal", s.auth(s.gitOperation("terminal.authorize", s.withSession(s.handleGitTerminal))))
	mux.Handle("DELETE /api/sessions/{id}/git/terminal/{grant}", s.auth(s.withSession(s.handleGitTerminal)))
	mux.Handle("POST /api/sessions/{id}/git/fetch", s.auth(s.gitOperation("fetch", s.withSession(s.handleGitFetch))))
	mux.Handle("POST /api/sessions/{id}/git/clone", s.auth(s.gitOperation("clone", s.withSession(s.handleGitClone))))
	mux.Handle("POST /api/sessions/{id}/git/pull", s.auth(s.gitOperation("pull", s.withSession(s.handleGitPull))))
	mux.Handle("POST /api/sessions/{id}/git/push-preview", s.auth(s.gitOperation("push-preview", s.withSession(s.handleGitPushPreview))))
	mux.Handle("POST /api/sessions/{id}/git/push", s.auth(s.gitOperation("push", s.withSession(s.handleGitPush))))
	mux.Handle("POST /api/sessions/{id}/git/discard", s.auth(s.gitOperation("discard", s.withSession(s.handleGitDiscard))))
	mux.Handle("GET /api/sessions/{id}/history", s.auth(s.withSession(s.handleHistory)))
	mux.Handle("GET /api/sessions/{id}/outline", s.auth(s.withSession(s.handleOutline)))
	mux.Handle("GET /api/sessions/{id}/browser", s.auth(s.withSession(s.handleBrowser)))
	mux.Handle("POST /api/sessions/{id}/browser", s.auth(s.withSession(s.handleBrowser)))
	mux.Handle("DELETE /api/sessions/{id}/browser", s.auth(s.withSession(s.handleBrowser)))
	mux.Handle("GET /api/sessions/{id}/browser/clipboard", s.auth(s.withSession(s.handleBrowserClipboard)))
	mux.Handle("POST /api/sessions/{id}/browser/clipboard", s.auth(s.withSession(s.handleBrowserClipboard)))
	mux.Handle("GET /api/sessions/{id}/browser/desktop", s.auth(s.withSession(s.handleBrowserWS)))
	mux.Handle("GET /api/sessions/{id}/term", s.auth(s.withSession(s.handleTermWS)))
	mux.Handle("GET /api/sessions/{id}/term-record/stream", s.auth(s.withSession(s.handleTermRecordStream)))
	mux.Handle("GET /api/sessions/{id}/term-record/{conversation}/older", s.auth(s.withSession(s.handleTermRecordOlder)))
	mux.Handle("POST /api/sessions/{id}/term-record/{terminal}/input", s.auth(s.withSession(s.handleTermRecordInput)))
	mux.Handle("GET /api/sessions/{id}/chat", s.auth(s.withSession(s.handleChatWS)))
	mux.Handle("PUT /api/sessions/{id}/chat/requests/{request}", s.auth(s.withSession(s.handleChatRequestPut)))
	mux.Handle("GET /api/sessions/{id}/chat/requests/{request}", s.auth(s.withSession(s.handleChatRequestGet)))
	mux.Handle("POST /api/sessions/{id}/chat/requests/{request}", s.auth(s.withSession(s.handleChatRequestAction)))
	mux.Handle("GET /api/sessions/{id}/chat/requests", s.auth(s.withSession(s.handleChatRequestList)))
	mux.Handle("POST /api/sessions/{id}/chat/questions/{question}", s.auth(s.withSession(s.handleChatQuestionAnswer)))
	mux.Handle("GET /api/sessions/{id}/chat/threads", s.auth(s.withSession(s.handleThreadList)))
	mux.Handle("POST /api/sessions/{id}/chat/threads", s.auth(s.withSession(s.handleThreadNew)))
	mux.Handle("POST /api/sessions/{id}/chat/threads/{tid}/activate", s.auth(s.withSession(s.handleThreadActivate)))
	mux.Handle("PATCH /api/sessions/{id}/chat/threads/{tid}", s.auth(s.withSession(s.handleThreadRename)))
	mux.Handle("DELETE /api/sessions/{id}/chat/threads/{tid}", s.auth(s.withSession(s.handleThreadDelete)))
	// 旧入口：语义已并入「新建对话线程」，保留路由兼容尚未刷新的页面
	mux.Handle("POST /api/sessions/{id}/chat/reset", s.auth(s.withSession(s.handleThreadNew)))
	mux.Handle("GET /api/tunnel", s.auth(http.HandlerFunc(s.handleTunnelWS)))
	mux.Handle("GET /api/tunnel/status", s.auth(http.HandlerFunc(s.handleTunnelStatus)))
	mux.Handle("POST /api/tunnel/pair", s.auth(http.HandlerFunc(s.handleTunnelPair)))
	// Redemption is unauthenticated by design: the pairing code is the credential.
	mux.HandleFunc("POST /api/tunnel/pair/redeem", s.handleTunnelPairRedeem)
	mux.Handle("GET /api/tunnel/clients", s.auth(http.HandlerFunc(s.handleTunnelClients)))
	mux.Handle("GET /api/tunnel/clients/{name}", s.auth(http.HandlerFunc(s.handleTunnelClientGet)))

	// 预览直链自带通行证（见 preview.go），不走 s.auth
	mux.HandleFunc("GET /preview/", s.handlePreviewServe)

	mux.Handle("/", staticHandler())

	return mux
}

func (s *Server) Run(ctx context.Context) error {
	ln, err := net.Listen("tcp", s.bootListen)
	if err != nil {
		return err
	}
	return s.Serve(ctx, ln)
}

// Serve consumes the listener and starts background work once. Close owns
// shutdown; the application supplies cancellation instead of package signals.
func (s *Server) Serve(ctx context.Context, ln net.Listener) error {
	if !s.serving.CompareAndSwap(false, true) {
		_ = ln.Close()
		return errors.New("server already served")
	}
	if err := ctx.Err(); err != nil {
		_ = ln.Close()
		return err
	}
	srv := &http.Server{Handler: s.Handler(), ReadHeaderTimeout: 10 * time.Second}
	release, ok := s.track(func() { _ = srv.Close(); _ = ln.Close() })
	if !ok {
		_ = ln.Close()
		return errors.New("server is closed")
	}
	defer release()
	defer srv.Close()
	s.restoreKeepalive(filepath.Join(s.cfg.DataDir, keepaliveFile))
	s.spawn(s.keepaliveSaver)
	s.spawn(s.imageJanitor)
	s.spawn(s.credSyncLoop)
	s.spawn(s.idleReaper)
	s.spawn(s.storageLoop)
	s.spawn(s.storageQuotaLoop)
	s.spawn(s.storageMaintenanceLoop)
	s.spawn(s.pricingLoop)
	s.spawn(s.imageUpdateLoop)
	s.spawn(s.termUsageLoop)
	s.spawn(s.termWatchLoop)
	s.spawn(s.tokenJanitor)
	s.spawn(s.announcementLoop)
	s.spawn(s.networkLoop)
	if err := s.applyTunnel(); err != nil {
		log.Printf("tunnel disabled: %v", err)
	}
	if err := s.applyProxyBridge(); err != nil {
		log.Printf("account proxy bridge disabled: %v", err)
	}
	if err := s.startUsageTelemetry(); err != nil {
		log.Printf("usage telemetry disabled: %v", err)
	}
	if _, ok := s.track(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		s.extensions.Close(ctx)
	}); ok {
		s.applyExtensions()
	}
	s.loadQuotaWindows()           // a five-hour pause holds the queue until its reset
	s.spawn(s.dispatchQueuedChats) // follow-ups queued before a restart run in order
	log.Printf("agentbox listening on http://%s", ln.Addr())
	serveErr := make(chan error, 1)
	go func() { serveErr <- srv.Serve(ln) }()
	var err error
	select {
	case err = <-serveErr:
	case <-ctx.Done():
		log.Printf("shutdown requested: %v", ctx.Err())
	case <-s.workContext().Done():
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	closeErr := s.Close(shutdownCtx)
	if errors.Is(err, http.ErrServerClosed) {
		err = nil
	}
	return errors.Join(err, closeErr)
}

// staticHandler 用「内容哈希版本化路径」发布前端资源：index.html 里的资源
// webFS 是前端静态资源：默认取嵌入的 static/，AGENTBOX_WEB_DIR 指向磁盘目录时热加载。
func webFS() fs.FS {
	if dev := os.Getenv("AGENTBOX_WEB_DIR"); dev != "" {
		return os.DirFS(dev)
	}
	sub, err := fs.Sub(web.FS, "static")
	if err != nil {
		panic(err)
	}
	return sub
}

// 引用形如 /_v/<hash>/js/main.js（{{BUILD}} 占位符启动时替换），ES Module 的
// 相对 import 自动继承该前缀。内容一变哈希即变、URL 全新，所以哈希路径可以
// 放心长缓存（immutable）；而 index.html 本身 no-cache。这是唯一能穿透
// Cloudflare 的方案——CF 会把 .js/.css 的 Cache-Control 重写成 max-age=14400
// 并做边缘缓存，单纯 no-cache 到不了浏览器。
func staticHandler() http.Handler {
	fsys := webFS()
	dev := os.Getenv("AGENTBOX_WEB_DIR")
	if dev != "" {
		log.Printf("serving web UI from %s", dev)
	}
	build := assetBuildID(fsys)
	log.Printf("web asset build id: %s", build)
	files := http.FileServerFS(fsys)

	loadIndex := func() []byte {
		raw, err := fs.ReadFile(fsys, "index.html")
		if err != nil {
			return []byte("index.html missing")
		}
		return bytes.ReplaceAll(raw, []byte("{{BUILD}}"), []byte(build))
	}
	index := loadIndex()

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if p == "/" || p == "/index.html" {
			if dev != "" {
				index = loadIndex() // 开发模式磁盘热改，每次重读
			}
			w.Header().Set("Cache-Control", "no-cache")
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write(index)
			return
		}
		if rest, ok := strings.CutPrefix(p, "/_v/"); ok {
			hash, sub, _ := strings.Cut(rest, "/")
			if hash == build && dev == "" {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else {
				// 旧版本页面的哈希、或开发模式：按现行内容服务，不缓存
				w.Header().Set("Cache-Control", "no-cache")
			}
			r2 := new(http.Request)
			*r2 = *r
			u := *r.URL
			u.Path = "/" + sub
			r2.URL = &u
			files.ServeHTTP(w, r2)
			return
		}
		w.Header().Set("Cache-Control", "no-cache")
		files.ServeHTTP(w, r)
	})
}

// assetBuildID 对静态资源做内容哈希（含路径），资源不变则跨重启稳定。
func assetBuildID(fsys fs.FS) string {
	h := sha256.New()
	_ = fs.WalkDir(fsys, ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		raw, rerr := fs.ReadFile(fsys, path)
		if rerr != nil {
			return nil
		}
		h.Write([]byte(path))
		h.Write(raw)
		return nil
	})
	return hex.EncodeToString(h.Sum(nil))[:12]
}

// withSession resolves {id} to a session owned by the caller.
func (s *Server) withSession(fn func(http.ResponseWriter, *http.Request, store.Session)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sess, ok := s.store.Get(r.PathValue("id"))
		if !ok || sess.User != reqUser(r).Name {
			writeProblem(w, r, "session.access", "session_not_found")
			return
		}
		// Hidden delegation workers are reachable only through their owner.
		if _, worker, err := s.store.DelegationOwner(sess.ID); err != nil {
			writeProblem(w, r, "session.access", "internal_error")
			return
		} else if worker {
			writeProblem(w, r, "session.access", "session_not_found")
			return
		}
		fn(w, r, sess)
	})
}

// --- helpers ---

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	u := reqUser(r)
	q, metered := s.store.GetQuota(u.Name)
	scope := ""
	if instance, err := s.clientIdentity(); err == nil {
		scope = importFingerprint([]string{"chat-drafts-v1", instance, u.Name, u.CreatedAt.UTC().Format(time.RFC3339Nano)})
	}
	w.Header().Set("Cache-Control", "no-store")
	me := map[string]any{
		"draft_scope":         scope,
		"draft_protocol":      1,
		"chat_protocol":       1,
		"chat_scope":          s.chatRequestScope(u),
		"delegation_protocol": store.DelegationVersion,
		// Accepts chat request "suggestions"; older servers reject the field.
		"prompt_suggestions": 1,
		// Accepts chat request "questions" and answers at chat/questions/{id}.
		"chat_questions": 1,
		// Accepts chat request "delivery" (queue / steer) while a turn runs.
		"chat_followups": 1,
		// Accepts chat request "tasks" (Claude 5 task list tools).
		"chat_tasks": 1,
		// Workspace views list the extensions inspecting their model traffic.
		"extensions":               1,
		"user":                     u.Name,
		"role":                     u.Role,
		"models":                   s.cfg.GetModels(),
		"terminal_tips":            s.cfg.GetTerminalTips(),
		"timezone":                 s.cfg.GetTimeZone(),
		"chat_history_timeout_sec": s.cfg.GetChatHistoryTimeoutSec(),
		// 自己的额度：metered 为 false 就是不限额，前端不必显示余额。
		"quota": viewQuota(u.Name, q, metered),
	}
	// Only an admin can act on this, and disk levels are not for ordinary users.
	if u.Role == store.RoleAdmin {
		if low := s.lowStorageDisks(); len(low) > 0 {
			me["storage_low"] = map[string]any{"disks": low, "reserve_bytes": s.cfg.GetResources().MinFreeBytes}
		}
	}
	writeJSON(w, http.StatusOK, me)
}

// handlePing answers a tiny, unauthenticated request the client uses to gauge
// round-trip latency to the server. no-store keeps any proxy (Cloudflare) or the
// browser from serving it from cache, which would turn the measurement into
// fiction; the client also appends a cache-busting query.
func (s *Server) handlePing(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

type acctView struct {
	ModelReasoning        map[string]config.ReasoningCapability `json:"model_reasoning,omitempty"`
	Models                []config.ModelOption                  `json:"models,omitempty"`
	DefaultModel          string                                `json:"default_model,omitempty"`
	Access                *config.AccountAccess                 `json:"access,omitempty"`
	ID                    string                                `json:"id"`
	Type                  string                                `json:"type"`
	Label                 string                                `json:"label"`
	Sessions              int                                   `json:"sessions"`
	CredStatus            string                                `json:"cred_status"`
	ExpiresAt             int64                                 `json:"expires_at,omitempty"`
	RefreshTokenExpiresAt int64                                 `json:"refresh_token_expires_at,omitempty"`
	AutoRefresh           bool                                  `json:"auto_refresh"`
	ReauthReason          string                                `json:"reauth_reason,omitempty"`
	AuthMode              string                                `json:"auth_mode,omitempty"`
	BaseURL               string                                `json:"base_url,omitempty"` // 中转站地址（codex 读 config.toml，claude 读 env）
	WireAPI               string                                `json:"wire_api,omitempty"` // codex：responses | chat
	Env                   map[string]string                     `json:"env,omitempty"`
	ProxyID               string                                `json:"proxy_id,omitempty"` // 绑定的出口 IP 代理
	ProxyLabel            string                                `json:"proxy_label,omitempty"`
}

func (s *Server) accountView(a config.Account, sessions int) acctView {
	return s.accountViewAt(a, sessions, time.Now())
}

func (s *Server) accountViewAt(a config.Account, sessions int, now time.Time) acctView {
	status := s.credentialService().StatusAt(a, now)
	v := acctView{
		ID: a.ID, Type: a.Type, Label: a.Label, Sessions: sessions,
		CredStatus: status.Status, ExpiresAt: status.ExpiresAt, RefreshTokenExpiresAt: status.RefreshTokenExpiresAt,
		AutoRefresh: status.AutoRefresh, ReauthReason: status.ReauthReason,
		Env: a.Env, ProxyID: a.ProxyID, Access: a.Access, ModelReasoning: a.ModelReasoning,
		Models: a.Models, DefaultModel: a.DefaultModel,
	}
	if p, bound := s.cfg.AccountProxy(a.ID); bound {
		v.ProxyLabel = p.Name + " · " + p.DisplayURL()
	}
	switch a.Type {
	case config.AgentCodex:
		v.AuthMode = credentials.CodexAuthMode(a)
		if v.AuthMode != "oauth" {
			v.BaseURL, v.WireAPI = credentials.ReadCodexProvider(a.CredentialsDir)
		}
	case config.AgentClaude:
		// env 里有中转站令牌就是 apikey 模式（实测其优先于 OAuth 凭证）
		if base, token := claudeRelay(a); token != "" {
			v.AuthMode, v.BaseURL = "apikey", base
			v.CredStatus, v.ExpiresAt = "ok", 0
			v.RefreshTokenExpiresAt, v.AutoRefresh, v.ReauthReason = 0, false, ""
		} else {
			v.AuthMode = "oauth"
		}
	}
	return v
}

// execEnv is the full per-exec env for a session: account env, the account's
// outbound IP proxy when one is bound, plus the intranet proxy variable when
// the owning user has a live reverse tunnel.
func (s *Server) execEnv(sess store.Session) ([]string, error) {
	acct, err := s.sessionAccount(sess)
	if err != nil {
		return nil, err
	}
	env := make([]string, 0, len(acct.Env))
	for k, v := range acct.Env {
		env = append(env, k+"="+v)
	}
	sort.Strings(env)
	env = append(env, s.proxyEnvList(sess)...)
	if model := acct.ResolveModel(sess.DefaultModel); sess.Agent == config.AgentClaude && model != "" {
		// The workspace default takes precedence over an account model override.
		filtered := env[:0]
		for _, kv := range env {
			if !strings.HasPrefix(kv, "ANTHROPIC_MODEL=") {
				filtered = append(filtered, kv)
			}
		}
		env = append(filtered, "ANTHROPIC_MODEL="+model)
	}
	env = append(env, s.tunnelEnvList(sess)...)
	return s.usageTelemetryEnv(sess, s.modelGatewayEnv(sess, acct, env)), nil
}

// accountSessionCounts counts sessions per account across all users (guards
// account deletion and feeds the 设置页 display).
// Hidden delegation workers are internal caches, not workspaces anyone can
// delete; they never count and are removed with their account.
func (s *Server) accountSessionCounts() map[string]int {
	counts := map[string]int{}
	workers := s.store.DelegationWorkerIDs()
	for _, sess := range s.store.All() {
		if !workers[sess.ID] {
			counts[sess.AccountID]++
		}
	}
	return counts
}

func (s *Server) handleAccounts(w http.ResponseWriter, r *http.Request) {
	s.handleAccountsAt(w, r, time.Now())
}

func (s *Server) handleAccountsAt(w http.ResponseWriter, r *http.Request, now time.Time) {
	isAdmin := reqUser(r).Role == store.RoleAdmin
	counts := map[string]int{}
	if isAdmin {
		counts = s.accountSessionCounts()
	} else {
		sessions, _ := s.store.PublicSessions(reqUser(r).Name)
		for _, sess := range sessions {
			counts[sess.AccountID]++
		}
	}
	out := []acctView{}
	for _, a := range s.cfg.AccountList() {
		if !a.CanUse(reqUser(r).Name, isAdmin) {
			continue
		}
		v := s.accountViewAt(a, counts[a.ID], now)
		if !isAdmin {
			// 普通用户建会话只需要账号列表本身，env/base_url 里可能有密钥，
			// 出口 IP 也属于运维信息，一并摘掉。
			v.Access = nil
			v.ModelReasoning, v.Models = nil, nil
			v.Env, v.BaseURL = nil, ""
			v.ProxyID, v.ProxyLabel = "", ""
		}
		out = append(out, v)
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) workspaces() *workspace.Service {
	s.workspaceOnce.Do(func() {
		s.workspace = workspace.New(s.cfg, s.store, s.dock, s.sessionAccount, s.credentialService().Sync)
		s.workspace.SetNetworkHook(s.workspaceNetwork)
		s.workspace.SetMCPHook(s.syncMCPOnStart)
		s.workspace.SetConnectionHook(s.applyCodexEndpoint)
		s.workspace.SetLifecycleHook(s.emitWorkspaceLifecycle)
	})
	return s.workspace
}
