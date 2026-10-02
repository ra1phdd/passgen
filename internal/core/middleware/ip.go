package middleware

import (
	"net"
	"net/http"
	"strings"
)

// GetClientIP extracts the real client IP from a request.
// When trustProxy is true, checks X-Forwarded-For and X-Real-IP headers.
func GetClientIP(r *http.Request, trustProxy bool, trustedProxyCIDRs string) string {
	if trustProxy && isTrustedProxy(r.RemoteAddr, trustedProxyCIDRs) {
		// X-Forwarded-For может содержать цепочку IP: "client, proxy1, proxy2"
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			parts := strings.Split(xff, ",")
			if len(parts) > 0 {
				ip := strings.TrimSpace(parts[0])
				if net.ParseIP(ip) != nil {
					return ip
				}
			}
		}
		// X-Real-IP обычно содержит один IP
		if xri := r.Header.Get("X-Real-IP"); xri != "" {
			ip := strings.TrimSpace(xri)
			if net.ParseIP(ip) != nil {
				return ip
			}
		}
	}
	// Fallback на RemoteAddr
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func isTrustedProxy(remoteAddr, trustedProxyCIDRs string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	remoteIP := net.ParseIP(host)
	if remoteIP == nil {
		return false
	}
	for rawCIDR := range strings.SplitSeq(trustedProxyCIDRs, ",") {
		_, network, err := net.ParseCIDR(strings.TrimSpace(rawCIDR))
		if err == nil && network.Contains(remoteIP) {
			return true
		}
	}
	return false
}
