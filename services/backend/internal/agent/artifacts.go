package agent

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"

	"masters-thesis/backend/internal/auth"
	"masters-thesis/backend/internal/storage"
)

var artifactRefPattern = regexp.MustCompile(`^r[0-9]+_a[0-9]+$`)

const maxArtifactBytes = 16 << 20

type ArtifactHandler struct {
	store  *storage.Store
	client *s3.Client
	bucket string
}

func NewArtifactHandler(store *storage.Store, endpoint, bucket, key, secret string) (*ArtifactHandler, error) {
	target, err := url.Parse(endpoint)
	if err != nil || target.Host == "" || (target.Scheme != "http" && target.Scheme != "https") ||
		bucket == "" || key == "" || secret == "" {
		return nil, errors.New("S3_ENDPOINT_URL, S3_BUCKET, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are required for artifact reads")
	}

	client := s3.New(s3.Options{
		BaseEndpoint: aws.String(endpoint),
		Region:       "us-east-1",
		UsePathStyle: true,
		Credentials:  credentials.NewStaticCredentialsProvider(key, secret, ""),
	})
	return &ArtifactHandler{store: store, client: client, bucket: bucket}, nil
}

func (h *ArtifactHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	chatID, userID := r.PathValue("chat_id"), auth.UserID(ctx)
	if userID == "" {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	if err := h.store.CheckChatOwner(ctx, chatID, userID); err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, storage.ErrChatNotFound) {
			status = http.StatusNotFound
		} else if errors.Is(err, storage.ErrInvalidInput) {
			status = http.StatusBadRequest
		}
		http.Error(w, http.StatusText(status), status)
		return
	}

	prefix := "conversations/" + chatID + "/artifacts/"
	w.Header().Set("Cache-Control", "private, no-store")
	if ref := r.PathValue("artifact_ref"); ref != "" {
		if !artifactRefPattern.MatchString(ref) {
			http.NotFound(w, r)
			return
		}
		object, err := h.client.GetObject(ctx, &s3.GetObjectInput{
			Bucket: &h.bucket,
			Key:    aws.String(prefix + ref + ".json"),
		})
		if err != nil {
			var upstream smithy.APIError
			if errors.As(err, &upstream) && (upstream.ErrorCode() == "NoSuchKey" || upstream.ErrorCode() == "NotFound") {
				http.NotFound(w, r)
				return
			}
			artifactError(w, err)
			return
		}
		defer object.Body.Close()

		payload, err := io.ReadAll(io.LimitReader(object.Body, maxArtifactBytes+1))
		if err != nil {
			artifactError(w, err)
			return
		}
		if len(payload) > maxArtifactBytes || !json.Valid(payload) {
			artifactError(w, errors.New("invalid or oversized artifact"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write(payload)
		return
	}

	refs := make([]string, 0)
	pages := s3.NewListObjectsV2Paginator(h.client, &s3.ListObjectsV2Input{Bucket: &h.bucket, Prefix: &prefix})
	for pages.HasMorePages() {
		page, err := pages.NextPage(ctx)
		if err != nil {
			artifactError(w, err)
			return
		}
		for _, item := range page.Contents {
			key := aws.ToString(item.Key)
			if !strings.HasPrefix(key, prefix) || !strings.HasSuffix(key, ".json") {
				continue
			}
			ref := strings.TrimSuffix(strings.TrimPrefix(key, prefix), ".json")
			if artifactRefPattern.MatchString(ref) {
				refs = append(refs, ref)
			}
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(refs)
}

func artifactError(w http.ResponseWriter, err error) {
	slog.Error("Artifact read failed", "error", err)
	http.Error(w, "Artifact storage unavailable", http.StatusBadGateway)
}
