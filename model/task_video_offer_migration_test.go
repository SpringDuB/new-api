package model

import (
	"os"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

func TestTaskVideoOfferUpgradeDatabaseMatrix(t *testing.T) {
	for _, engine := range []common.DatabaseType{common.DatabaseTypeSQLite, common.DatabaseTypeMySQL, common.DatabaseTypePostgreSQL} {
		t.Run(string(engine), func(t *testing.T) {
			var driver gorm.Dialector
			versionQuery := "SELECT version()"
			switch engine {
			case common.DatabaseTypeSQLite:
				driver, versionQuery = sqlite.Open(":memory:"), "SELECT sqlite_version()"
			case common.DatabaseTypeMySQL:
				dsn := os.Getenv("TEST_MYSQL_DSN")
				if dsn == "" {
					t.Skip("TEST_MYSQL_DSN is not configured")
				}
				driver = mysql.Open(dsn)
			case common.DatabaseTypePostgreSQL:
				dsn := os.Getenv("TEST_POSTGRES_DSN")
				if dsn == "" {
					t.Skip("TEST_POSTGRES_DSN is not configured")
				}
				driver = postgres.Open(dsn)
			}
			db, err := gorm.Open(driver, &gorm.Config{NamingStrategy: schema.NamingStrategy{TablePrefix: "video_offer_upgrade_test_"}})
			require.NoError(t, err)
			sqlDB, err := db.DB()
			require.NoError(t, err)
			sqlDB.SetMaxOpenConns(1)
			previous := common.MainDatabaseType()
			common.SetMainDatabaseType(engine)
			t.Cleanup(func() { common.SetMainDatabaseType(previous) })
			tables := []any{&Channel{}, &Ability{}, &TaskPlugin{}}
			t.Cleanup(func() {
				assert.NoError(t, db.Migrator().DropTable(tables...))
				assert.NoError(t, sqlDB.Close())
			})
			require.NoError(t, db.AutoMigrate(tables...))
			var version string
			require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
			t.Logf("database version: %s", version)

			// A fresh deployment has no subscriptions to migrate.
			for range 2 {
				require.NoError(t, migrateTaskVideoOfferChannels(db))
			}

			const old, value, stable = "sd25-720p-per-video-4.5", "sd25-720p-per-video-4", "sd25-720p-per-video-5.5"
			const second = "seedance-2-5-per-second"
			const flash = "sd25-flash-720p-per-video-2.3"
			require.NoError(t, db.Create(&TaskPlugin{
				Key: "zenveo", APIVersion: 1, Version: "1.4.1+offers.custom", Active: true, Enabled: true,
				Source: "previous offer release", SourceHash: "override",
			}).Error)
			records := []struct {
				plugin, before, after, mapping, afterMapping string
				channelType                                  int
			}{
				{"g7zy", old + ",seedance_v2.0_fast,fh-magi2", flash + ",sd2-fast-720p-per-video-0.8", "", "", constant.ChannelTypeTaskPlugin},
				{"g7zy", value + ",video-alias", flash + ",video-alias", `{"` + value + `":"seedance_v2.5_full","video-alias":"` + value + `"}`, `{"` + flash + `":"seedance_v2.5_full","video-alias":"` + flash + `"}`, constant.ChannelTypeTaskPlugin},
				{"lecapi", old + ",sd25-720p-per-video-3," + stable + "," + second, old + ",sd25-720p-per-video-3," + stable + "," + second, "", "", constant.ChannelTypeTaskPlugin},
				{"ling-light", "sd25-720p-per-video-3,sd25-720p-per-video-3.5", stable, "", "", constant.ChannelTypeTaskPlugin},
				{"ling-light", value + ",sd25-720p-per-video-3.5", value + ",sd25-720p-per-video-3.5", `{"sd25-720p-per-video-3.5":"seedance2.5-LL-XS"}`, `{"sd25-720p-per-video-3.5":"seedance2.5-LL-XS"}`, constant.ChannelTypeTaskPlugin},
				{"mjapi", value + ",sd25-all-resolutions-per-second", stable, "", "", constant.ChannelTypeTaskPlugin},
				{"zenveo", value, value, "", "", constant.ChannelTypeTaskPlugin},
				{"miliapi", value + "," + stable, stable, "", "", constant.ChannelTypeTaskPlugin},
				{"yueqi", "seedance-2.5-超低价", stable, "", "", constant.ChannelTypeTaskPlugin},
				{"g7zy", old, old, "", "", constant.ChannelTypeNewAPI},
			}
			channels := make([]Channel, len(records))
			priority, weight, tag := int64(2), uint(3), "video"
			for i, record := range records {
				ch := &channels[i]
				*ch = Channel{
					Name: record.plugin, Type: record.channelType, Key: "fixture", Models: record.before,
					Group: "default,video", Status: common.ChannelStatusEnabled, Priority: &priority, Weight: &weight, Tag: &tag,
				}
				ch.SetSetting(dto.ChannelSettings{TaskPluginKey: record.plugin})
				ch.TestModel = common.GetPointer(strings.SplitN(record.before, ",", 2)[0])
				if record.mapping != "" {
					ch.ModelMapping = common.GetPointer(record.mapping)
				}
				require.NoError(t, db.Create(ch).Error)
				require.NoError(t, ch.UpdateAbilities(db))
			}

			for range 2 {
				require.NoError(t, migrateTaskVideoOfferChannels(db))
				for i, record := range records {
					var ch Channel
					require.NoError(t, db.First(&ch, channels[i].Id).Error)
					assert.Equal(t, record.after, ch.Models)
					assert.Equal(t, common.GetPointer(strings.SplitN(record.after, ",", 2)[0]), ch.TestModel)
					if record.afterMapping == "" {
						assert.Empty(t, ch.GetModelMapping())
					} else {
						assert.JSONEq(t, record.afterMapping, ch.GetModelMapping())
					}
					var abilities []Ability
					require.NoError(t, db.Where("channel_id = ?", ch.Id).Find(&abilities).Error)
					var actual []string
					for _, ability := range abilities {
						assert.True(t, ability.Enabled)
						assert.Equal(t, &priority, ability.Priority)
						assert.Equal(t, weight, ability.Weight)
						assert.Equal(t, &tag, ability.Tag)
						actual = append(actual, ability.Group+"/"+ability.Model)
					}
					var want []string
					for model := range strings.SplitSeq(record.after, ",") {
						want = append(want, "default/"+model, "video/"+model)
					}
					assert.ElementsMatch(t, want, actual)
				}
			}
		})
	}
}
