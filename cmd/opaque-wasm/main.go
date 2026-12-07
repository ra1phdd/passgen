//go:build js && wasm

package main

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"sync"
	"syscall/js"

	opaque "github.com/bytemare/opaque"
)

const serverIdentity = "passgen-opaque"

var pending = struct {
	sync.Mutex
	clients map[string]*opaque.Client
}{clients: make(map[string]*opaque.Client)}

func main() {
	global := js.Global()
	global.Set("passgenOpaque", map[string]any{
		"registrationStart":  js.FuncOf(registrationStart),
		"registrationFinish": js.FuncOf(registrationFinish),
		"loginStart":         js.FuncOf(loginStart),
		"loginFinish":        js.FuncOf(loginFinish),
		"clear":              js.FuncOf(clear),
	})
	select {}
}

func registrationStart(_ js.Value, args []js.Value) any {
	if len(args) != 1 {
		return failure("password is required")
	}
	client, err := opaque.DefaultConfiguration().Client()
	if err != nil {
		return failure(err.Error())
	}
	request, err := client.RegistrationInit([]byte(args[0].String()))
	if err != nil {
		return failure(err.Error())
	}
	id := transactionID()
	pending.Lock()
	pending.clients[id] = client
	pending.Unlock()
	return success(map[string]any{"id": id, "message": encode(request.Serialize())})
}

func registrationFinish(_ js.Value, args []js.Value) any {
	if len(args) != 3 {
		return failure("registration arguments are incomplete")
	}
	client, ok := takeClient(args[0].String())
	if !ok {
		return failure("registration transaction expired")
	}
	defer client.ClearState()
	response, err := client.Deserialize.RegistrationResponse(decode(args[1].String()))
	if err != nil {
		return failure(err.Error())
	}
	record, exportKey, err := client.RegistrationFinalize(response, []byte(args[2].String()), []byte(serverIdentity))
	if err != nil {
		return failure(err.Error())
	}
	return success(map[string]any{"record": encode(record.Serialize()), "exportKey": encode(exportKey)})
}

func loginStart(_ js.Value, args []js.Value) any {
	if len(args) != 1 {
		return failure("password is required")
	}
	client, err := opaque.DefaultConfiguration().Client()
	if err != nil {
		return failure(err.Error())
	}
	request, err := client.GenerateKE1([]byte(args[0].String()))
	if err != nil {
		return failure(err.Error())
	}
	id := transactionID()
	pending.Lock()
	pending.clients[id] = client
	pending.Unlock()
	return success(map[string]any{"id": id, "message": encode(request.Serialize())})
}

func loginFinish(_ js.Value, args []js.Value) any {
	if len(args) != 3 {
		return failure("login arguments are incomplete")
	}
	client, ok := takeClient(args[0].String())
	if !ok {
		return failure("login transaction expired")
	}
	defer client.ClearState()
	response, err := client.Deserialize.KE2(decode(args[1].String()))
	if err != nil {
		return failure(err.Error())
	}
	ke3, sessionKey, exportKey, err := client.GenerateKE3(response, []byte(args[2].String()), []byte(serverIdentity))
	if err != nil {
		return failure(err.Error())
	}
	return success(map[string]any{"message": encode(ke3.Serialize()), "sessionKey": encode(sessionKey), "exportKey": encode(exportKey)})
}

func clear(_ js.Value, args []js.Value) any {
	if len(args) == 1 {
		if client, ok := takeClient(args[0].String()); ok {
			client.ClearState()
		}
	}
	return success(nil)
}

func takeClient(id string) (*opaque.Client, bool) {
	pending.Lock()
	defer pending.Unlock()
	client, ok := pending.clients[id]
	if ok {
		delete(pending.clients, id)
	}
	return client, ok
}

func transactionID() string {
	var value [16]byte
	if _, err := rand.Read(value[:]); err != nil {
		panic(fmt.Sprintf("generate opaque transaction id: %v", err))
	}
	return hex.EncodeToString(value[:])
}

func encode(value []byte) string { return base64.RawURLEncoding.EncodeToString(value) }

func decode(value string) []byte {
	decoded, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		return nil
	}
	return decoded
}

func success(value map[string]any) map[string]any {
	return map[string]any{"ok": true, "value": value}
}

func failure(message string) map[string]any {
	return map[string]any{"ok": false, "error": message}
}
