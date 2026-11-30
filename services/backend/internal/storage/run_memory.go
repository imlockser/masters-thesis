package storage

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var ErrRunMemoryGrant = errors.New("invalid run memory grant")

type RunMemoryCallback struct {
	RunID           string `gorm:"type:uuid;primaryKey"`
	ExpectedVersion int64  `gorm:"primaryKey;autoIncrement:false"`
	StepID          *int64
	SummaryHash     []byte
	Version         int64
}

func (s *Store) SaveAgentMemory(ctx context.Context, runID string, stepID int64, summary string) (UserMemory, error) {
	var memory UserMemory
	if uuid.Validate(runID) != nil || stepID < 1 || strings.TrimSpace(summary) == "" {
		return memory, ErrInvalidInput
	}
	summary = strings.TrimSpace(summary)
	digest := sha256.Sum256([]byte(summary))
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var run AgentRun
		if err := tx.First(&run, "id = ?", runID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrRunMemoryGrant
			}
			return err
		}
		// Use the same lock order as finishing a run or deleting a chat.
		var chat Chat
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&chat, "id = ?", run.ChatID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrRunMemoryGrant
			}
			return err
		}
		if err := tx.First(&run, "id = ?", runID).Error; err != nil {
			return err
		}
		if run.State != "pending" {
			return ErrRunMemoryGrant
		}

		var receipt RunMemoryCallback
		err := tx.Where("run_id = ? AND step_id = ?", runID, stepID).Take(&receipt).Error
		if err == nil {
			if subtle.ConstantTimeCompare(digest[:], receipt.SummaryHash) != 1 {
				return ErrMemoryConflict
			}
			memory = UserMemory{UserID: chat.UserID, Version: receipt.Version}
			return nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}

		version := run.Payload.MemoryVersion
		err = tx.Where("run_id = ?", runID).Order("version DESC").Take(&receipt).Error
		if err == nil {
			if receipt.StepID != nil && stepID <= *receipt.StepID {
				return ErrMemoryConflict
			}
			version = receipt.Version
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}

		memory, err = (&Store{db: tx}).SaveUserMemory(ctx, chat.UserID, summary, version)
		if err != nil {
			return err
		}
		return tx.Create(&RunMemoryCallback{
			RunID: runID, ExpectedVersion: version, StepID: &stepID,
			SummaryHash: digest[:], Version: memory.Version,
		}).Error
	})
	return memory, err
}
