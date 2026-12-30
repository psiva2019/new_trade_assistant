import { useEffect, useState } from "react";
import { StyleSheet, Text, View, Button, Platform, Alert } from "react-native";
import * as LocalAuthentication from "expo-local-authentication";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";

export default function App() {
  const [authenticated, setAuthenticated] = useState(false);

  useEffect(() => {
    Notifications.registerForPushNotificationsAsync().then((token) => {
      console.log("Push token:", token.data);
    });
  }, []);

  const authenticate = async () => {
    const hasHardware = await LocalAuthentication.hasHardwareAsync();
    if (!hasHardware) {
      setAuthenticated(true);
      return;
    }
    const result = await LocalAuthentication.authenticate({
      promptMessage: "Authenticate to access settings",
    });
    if (result.success) setAuthenticated(true);
    else Alert.alert("Auth failed", "Cannot access settings");
  };

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Binance Trader</Text>
      {authenticated ? (
        <View style={styles.card}>
          <Text>Settings</Text>
          <Button title="Binance Keys" onPress={() => {}} />
          <Button title="AI Config" onPress={() => {}} />
          <Button title="Risk Rules" onPress={() => {}} />
        </View>
      ) : (
        <Button title="Authenticate (FaceID)" onPress={authenticate} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: "center", alignItems: "center", padding: 20 },
  title: { fontSize: 24, fontWeight: "bold", marginBottom: 20 },
  card: { gap: 12 },
});
