package model

import (
	"errors"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

const CanvasTokenKeyPrefix = "canvas_"

var ErrCanvasDefaultTokenUnavailable = errors.New("canvas default token is unavailable")

// IsCanvasDefaultToken checks the authoritative association, including for legacy keys.
func IsCanvasDefaultToken(userID, tokenID int) (bool, error) {
	var count int64
	err := DB.Model(&User{}).Where("id = ? AND default_token_id = ?", userID, tokenID).Count(&count).Error
	return count == 1, err
}

// EnsureCanvasDefaultTokenWithTx initializes only users that have never received
// a default token. The association survives token revocation and deletion.
// Callers keep this transaction open until the dependent action commits.
func EnsureCanvasDefaultTokenWithTx(tx *gorm.DB, userID int) (*User, *Token, error) {
	var user User
	if err := lockForUpdate(tx).First(&user, userID).Error; err != nil {
		return nil, nil, err
	}
	if user.Status != common.UserStatusEnabled {
		return nil, nil, ErrUserSessionInactive
	}
	if user.DefaultTokenID == nil {
		token, err := issueCanvasDefaultToken(tx, user.Id)
		if err != nil {
			return nil, nil, err
		}
		user.DefaultTokenID = &token.Id
		return &user, token, nil
	}
	var token Token
	if err := lockForUpdate(tx).Where("id = ? AND user_id = ?", *user.DefaultTokenID, user.Id).First(&token).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil, ErrCanvasDefaultTokenUnavailable
		}
		return nil, nil, err
	}
	if !canvasTokenUsable(&token) {
		return nil, nil, ErrCanvasDefaultTokenUnavailable
	}
	return &user, &token, nil
}

func canvasTokenUsable(token *Token) bool {
	return token.Key != "" && token.Status == common.TokenStatusEnabled &&
		(token.ExpiredTime == -1 || token.ExpiredTime > common.GetTimestamp()) && (token.UnlimitedQuota || token.RemainQuota > 0)
}

func issueCanvasDefaultToken(tx *gorm.DB, userID int) (*Token, error) {
	key, err := common.GenerateKey()
	if err != nil {
		return nil, err
	}
	token := Token{
		UserId: userID, Name: "Stolas default", Key: CanvasTokenKeyPrefix + key,
		Status: common.TokenStatusEnabled, CreatedTime: common.GetTimestamp(),
		AccessedTime: common.GetTimestamp(), ExpiredTime: -1,
		UnlimitedQuota: true, AllowUserQuotaQuery: true, Group: "auto",
	}
	// The token key must stay out of SQL logs even when debug logging is on.
	if err := tx.Session(&gorm.Session{Logger: logger.Discard}).Create(&token).Error; err != nil {
		return nil, err
	}
	result := tx.Model(&User{}).Where("id = ?", userID).Update("default_token_id", token.Id)
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected != 1 {
		return nil, ErrCanvasDefaultTokenUnavailable
	}
	return &token, nil
}

// ManageCanvasCredential changes the credential only after an explicit, verified
// dashboard action. Revocation leaves the association in place so login cannot undo it.
func ManageCanvasCredential(identity AuthSessionIdentity, recoverCredential bool) error {
	return DB.Transaction(func(tx *gorm.DB) error {
		if err := ValidateAuthSessionWithTx(tx, identity); err != nil {
			return err
		}
		var user User
		if err := tx.First(&user, identity.UserID).Error; err != nil {
			return err
		}
		if user.DefaultTokenID != nil {
			var token Token
			err := lockForUpdate(tx).Where("id = ? AND user_id = ?", *user.DefaultTokenID, user.Id).First(&token).Error
			if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
			if err == nil {
				if recoverCredential && canvasTokenUsable(&token) {
					return nil
				}
				if err := invalidateTokenCacheForMutation(token.Key); err != nil {
					return err
				}
				if err := tx.Delete(&token).Error; err != nil {
					return err
				}
			}
		}
		if !recoverCredential {
			return nil
		}
		_, err := issueCanvasDefaultToken(tx, user.Id)
		return err
	})
}
