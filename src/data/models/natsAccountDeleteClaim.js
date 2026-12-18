'use strict'

module.exports = (sequelize, DataTypes) => {
  const NatsAccountDeleteClaim = sequelize.define('NatsAccountDeleteClaim', {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
      allowNull: false,
      field: 'id'
    },
    accountPublicKey: {
      type: DataTypes.TEXT,
      allowNull: false,
      unique: true,
      field: 'account_public_key'
    },
    accountName: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'account_name'
    },
    claim: {
      type: DataTypes.TEXT,
      allowNull: false,
      field: 'claim'
    }
  }, {
    tableName: 'NatsAccountDeleteClaims',
    timestamps: true,
    underscored: true
  })

  return NatsAccountDeleteClaim
}
