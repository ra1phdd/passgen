package opaque

import (
	"bytes"
	"testing"

	opaque "github.com/bytemare/opaque"
	"github.com/bytemare/opaque/message"
)

func TestServerCompletesOPAQUERegistrationAndLogin(t *testing.T) {
	t.Parallel()
	server, err := New("")
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	conf := opaque.DefaultConfiguration()
	client, err := conf.Client()
	if err != nil {
		t.Fatalf("Client() error = %v", err)
	}
	password := []byte("Master!Password1")
	clientID := []byte("alice")
	credentialID := []byte("credential-id")

	registrationRequest, err := client.RegistrationInit(password)
	if err != nil {
		t.Fatalf("RegistrationInit() error = %v", err)
	}
	registrationResponse, err := server.RegistrationResponse(registrationRequest.Serialize(), credentialID)
	if err != nil {
		t.Fatalf("RegistrationResponse() error = %v", err)
	}
	registrationRecord, exportKey, err := client.RegistrationFinalize(mustRegistrationResponse(t, client, registrationResponse), clientID, server.Identity())
	if err != nil {
		t.Fatalf("RegistrationFinalize() error = %v", err)
	}
	if len(exportKey) == 0 {
		t.Fatal("registration export key is empty")
	}

	client, err = conf.Client()
	if err != nil {
		t.Fatalf("Client() for login error = %v", err)
	}
	ke1, err := client.GenerateKE1(password)
	if err != nil {
		t.Fatalf("GenerateKE1() error = %v", err)
	}
	ke2, output, err := server.LoginStart(ke1.Serialize(), registrationRecord.Serialize(), credentialID, clientID)
	if err != nil {
		t.Fatalf("LoginStart() error = %v", err)
	}
	ke3, loginKey, loginExportKey, err := client.GenerateKE3(mustKE2(t, client, ke2), clientID, server.Identity())
	if err != nil {
		t.Fatalf("GenerateKE3() error = %v", err)
	}
	if err := server.LoginFinish(ke3.Serialize(), output); err != nil {
		t.Fatalf("LoginFinish() error = %v", err)
	}
	if !bytes.Equal(exportKey, loginExportKey) || len(loginKey) == 0 {
		t.Fatal("OPAQUE keys did not match")
	}
}

func mustRegistrationResponse(t *testing.T, client *opaque.Client, raw []byte) *message.RegistrationResponse {
	t.Helper()
	response, err := client.Deserialize.RegistrationResponse(raw)
	if err != nil {
		t.Fatalf("RegistrationResponse deserialize error = %v", err)
	}
	return response
}

func mustKE2(t *testing.T, client *opaque.Client, raw []byte) *message.KE2 {
	t.Helper()
	response, err := client.Deserialize.KE2(raw)
	if err != nil {
		t.Fatalf("KE2 deserialize error = %v", err)
	}
	return response
}
