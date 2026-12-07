package opaque

import (
	"encoding/hex"
	"errors"
	"fmt"

	opaquev1 "github.com/bytemare/opaque"
)

var errMissingServerMaterial = errors.New("opaque server material is missing")

// Server wraps the OPAQUE server with transport-neutral byte methods.
type Server struct {
	server     *opaquev1.Server
	identity   []byte
	fakeRecord []byte
}

// LoginState holds server verification state for one in-flight OPAQUE exchange.
type LoginState struct {
	output *opaquev1.ServerOutput
}

// New creates an OPAQUE server from an encoded long-term key material value.
// An empty value creates ephemeral material for local development only.
func New(materialHex string) (*Server, error) {
	conf := opaquev1.DefaultConfiguration()
	var material *opaquev1.ServerKeyMaterial
	var err error
	if materialHex == "" {
		privateKey, publicKey := conf.KeyGen()
		material = &opaquev1.ServerKeyMaterial{
			PrivateKey:     privateKey,
			PublicKeyBytes: publicKey.Encode(),
			OPRFGlobalSeed: conf.GenerateOPRFSeed(),
			Identity:       []byte("passgen-opaque"),
		}
	} else {
		encoded, decodeErr := hex.DecodeString(materialHex)
		if decodeErr != nil {
			return nil, fmt.Errorf("decode opaque server material: %w", decodeErr)
		}
		material, err = conf.DecodeServerKeyMaterial(encoded)
		if err != nil {
			return nil, fmt.Errorf("decode opaque server material: %w", err)
		}
		if len(material.Identity) == 0 {
			return nil, errMissingServerMaterial
		}
	}
	server, err := conf.Server()
	if err != nil {
		return nil, fmt.Errorf("create opaque server: %w", err)
	}
	if err := server.SetKeyMaterial(material); err != nil {
		return nil, fmt.Errorf("set opaque server material: %w", err)
	}
	fake, err := conf.GetFakeRecord(nil)
	if err != nil {
		return nil, fmt.Errorf("prepare unavailable OPAQUE record: %w", err)
	}
	return &Server{server: server, identity: append([]byte(nil), material.Identity...), fakeRecord: fake.Serialize()}, nil
}

// Identity returns the server identity bound into OPAQUE transcripts.
func (s *Server) Identity() []byte {
	return append([]byte(nil), s.identity...)
}

// RegistrationResponse evaluates a client registration request.
func (s *Server) RegistrationResponse(request []byte, credentialID []byte) ([]byte, error) {
	parsed, err := s.server.Deserialize.RegistrationRequest(request)
	if err != nil {
		return nil, fmt.Errorf("decode registration request: %w", err)
	}
	response, err := s.server.RegistrationResponse(parsed, credentialID, nil)
	if err != nil {
		return nil, fmt.Errorf("create registration response: %w", err)
	}
	return response.Serialize(), nil
}

// LoginStart responds to a client KE1 and returns the server state needed for KE3 verification.
func (s *Server) LoginStart(ke1Bytes, recordBytes, credentialID, clientIdentity []byte) ([]byte, *LoginState, error) {
	ke1, err := s.server.Deserialize.KE1(ke1Bytes)
	if err != nil {
		return nil, nil, fmt.Errorf("decode ke1: %w", err)
	}
	record, err := s.server.Deserialize.RegistrationRecord(recordBytes)
	if err != nil {
		return nil, nil, fmt.Errorf("decode registration record: %w", err)
	}
	clientRecord := &opaquev1.ClientRecord{
		CredentialIdentifier: append([]byte(nil), credentialID...),
		ClientIdentity:       append([]byte(nil), clientIdentity...),
		RegistrationRecord:   record,
	}
	ke2, output, err := s.server.GenerateKE2(ke1, clientRecord)
	if err != nil {
		return nil, nil, fmt.Errorf("create ke2: %w", err)
	}
	return ke2.Serialize(), &LoginState{output: output}, nil
}

// UnavailableLoginStart constructs an ordinary exchange for a missing or inactive account.
// The caller must not associate its state with an account that can sign in.
func (s *Server) UnavailableLoginStart(ke1Bytes, credentialID, clientIdentity []byte) ([]byte, *LoginState, error) {
	// Reuse the same deserialization and crypto path as an ordinary login.
	return s.LoginStart(ke1Bytes, s.fakeRecord, credentialID, clientIdentity)
}

// LoginFinish validates a client KE3 and authenticates the exchange.
func (s *Server) LoginFinish(ke3Bytes []byte, state *LoginState) error {
	if state == nil || state.output == nil {
		return errors.New("opaque login state is missing")
	}
	ke3, err := s.server.Deserialize.KE3(ke3Bytes)
	if err != nil {
		return fmt.Errorf("decode ke3: %w", err)
	}
	if err := s.server.LoginFinish(ke3, state.output.ClientMAC); err != nil {
		return fmt.Errorf("verify ke3: %w", err)
	}
	return nil
}

// ValidateRecord checks a serialized OPAQUE registration record.
func (s *Server) ValidateRecord(record []byte) error {
	if _, err := s.server.Deserialize.RegistrationRecord(record); err != nil {
		return fmt.Errorf("decode registration record: %w", err)
	}
	return nil
}

// MaterialHex generates an encoded server material value for initial deployment.
func (s *Server) MaterialHex() string {
	return hex.EncodeToString(s.server.ServerKeyMaterial.Encode())
}
