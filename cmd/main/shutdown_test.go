package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"strings"
	"testing"
)

func TestBindListenersReleasesFirstSocketWhenSecondBindFails(t *testing.T) {
	t.Parallel()
	backend, frontend, err := bindListeners(t.Context(), "127.0.0.1:0", "invalid-address")
	if err == nil || !strings.Contains(err.Error(), "bind frontend listener") || backend != nil || frontend != nil {
		t.Fatalf("bindListeners() = %v, %v, %v; want frontend bind error", backend, frontend, err)
	}
}

func TestBindListenersAcquiresBothLoopbackSockets(t *testing.T) {
	t.Parallel()
	backend, frontend, err := bindListeners(t.Context(), "127.0.0.1:0", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	for _, listener := range []net.Listener{backend, frontend} {
		t.Cleanup(func() {
			if err := listener.Close(); err != nil {
				t.Error(err)
			}
		})
	}
	if backend.Addr().String() == frontend.Addr().String() {
		t.Fatal("both listeners claim the same address")
	}
}

func TestServePairDrainsIngressBeforeBackend(t *testing.T) {
	t.Parallel()
	var order []string
	ingress := stopTestServer{name: "frontend", order: &order, drainErr: nil}
	backend := stopTestServer{name: "backend", order: &order, drainErr: nil}
	initErr := errors.New("synthetic listener failure")
	if err := drainServers(t.Context(), ingress, backend, initErr); !errors.Is(err, initErr) {
		t.Fatalf("drainServers() = %v; want listener error", err)
	}
	if len(order) != 2 || order[0] != "frontend:shutdown" || order[1] != "backend:shutdown" {
		t.Fatalf("shutdown order = %v; want frontend then backend", order)
	}
}

func TestServePairReportsDrainFailureAndClosesServers(t *testing.T) {
	t.Parallel()
	var order []string
	ingress := stopTestServer{name: "frontend", order: &order, drainErr: context.DeadlineExceeded}
	backend := stopTestServer{name: "backend", order: &order, drainErr: context.DeadlineExceeded}
	if err := drainServers(t.Context(), ingress, backend, http.ErrServerClosed); !errors.Is(err, context.DeadlineExceeded) || errors.Is(err, http.ErrServerClosed) {
		t.Fatalf("drainServers() = %v; want only the drain failure", err)
	}
	if len(order) != 4 || order[1] != "frontend:close" || order[3] != "backend:close" {
		t.Fatalf("shutdown order = %v; want fallback close on both servers", order)
	}
}

type stopTestServer struct {
	name     string
	order    *[]string
	drainErr error
}

func (s stopTestServer) Shutdown(context.Context) error {
	*s.order = append(*s.order, s.name+":shutdown")
	return s.drainErr
}

func (s stopTestServer) Close() error {
	*s.order = append(*s.order, s.name+":close")
	return nil
}
